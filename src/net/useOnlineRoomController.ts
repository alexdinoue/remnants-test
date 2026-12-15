import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PUBLIC_BETA_FORMAT } from '../engine/decks';
import { otherPlayer } from '../engine/reducer';
import type {
  DeckList,
  MatchAction,
  MatchState,
  ReleaseFormatId,
} from '../engine/types';
import type { ConnectionStatus, MatchController } from './matchController';
import {
  LEGACY_PLAYER_NAME_KEY,
  loadPlaytestPreferences,
  loadSavedHostPlaytestKey,
  loadSavedRoomInviteToken,
  saveHostPlaytestKey,
  savePlaytestPreferences,
  saveRoomInviteToken,
} from './playtestPreferences';
import {
  parseServerMessage,
  type ClientToServerMessage,
  type FirstPlayerPreference,
  type RoomPublicState,
  type RoomSeat,
} from './protocol';

export const PLAYER_NAME_STORAGE_KEY = LEGACY_PLAYER_NAME_KEY;

const HEARTBEAT_INTERVAL_MS = 25_000;
const RECONNECT_BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 8_000, 8_000] as const;
const MAX_RECONNECT_ATTEMPTS = RECONNECT_BACKOFF_MS.length;
const ROOM_CODE_PATTERN = /^[A-Z0-9]{4,12}$/;

const FATAL_ERROR_CODES = new Set([
  'ROOM_NOT_FOUND',
  'ROOM_FULL',
  'INVALID_ROOM_CODE',
  'INVITE_REQUIRED',
]);

export interface StoredRoomSession {
  seat: RoomSeat;
  reconnectToken: string;
  displayName: string;
}

interface ActiveConnectionTarget {
  roomCode: string;
  displayName: string;
  preferredSeat?: RoomSeat;
  inviteToken?: string;
}

export interface CreateOnlineRoomOptions {
  format?: ReleaseFormatId;
  inviteOnly?: boolean;
  hostPlaytestKey?: string;
}

export interface CreateOnlineRoomResult {
  roomCode: string;
  room: RoomPublicState;
  inviteToken: string | null;
}

export interface OnlineRoomController {
  roomCode: string | null;
  inviteToken: string | null;
  seat: RoomSeat | null;
  room: RoomPublicState | null;
  matchState: MatchState | null;
  opponentPromptLabel: string | null;
  connectionStatus: ConnectionStatus;
  isBusy: boolean;
  error: string | null;
  lastErrorCode: string | null;
  matchController: MatchController | null;
  spectatorController: MatchController | null;
  createAndJoin: (displayName: string, opts?: CreateOnlineRoomOptions) => Promise<void>;
  joinRoom: (
    code: string,
    displayName: string,
    preferredSeat?: RoomSeat,
    inviteToken?: string | null
  ) => Promise<void>;
  reconnect: () => void;
  leaveRoom: () => void;
  submitDeck: (deck: DeckList) => void;
  setReady: (ready: boolean) => void;
  startMatch: () => void;
  setFirstPlayerPref: (pref: FirstPlayerPreference) => void;
  setHoldPriority: (hold: boolean) => void;
  dispatch: (action: MatchAction) => void;
  concede: () => void;
  requestRematch: () => void;
  returnToLobby: () => void;
  clearError: () => void;
}

export function normalizeRoomCodeInput(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 12);
}

function getRoomStorageKey(roomCode: string): string {
  return `remnants:room:${roomCode.trim().toUpperCase()}`;
}

export function loadSavedPlayerName(): string {
  return loadPlaytestPreferences().playerName;
}

export function savePlayerName(name: string): void {
  savePlaytestPreferences({ playerName: name });
}

export function loadStoredRoomSession(roomCode: string): StoredRoomSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(getRoomStorageKey(roomCode));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const obj = parsed as Record<string, unknown>;
    if (
      (obj.seat === 'P1' || obj.seat === 'P2' || obj.seat === 'SPECTATOR') &&
      typeof obj.reconnectToken === 'string' &&
      obj.reconnectToken.length > 0
    ) {
      return {
        seat: obj.seat,
        reconnectToken: obj.reconnectToken,
        displayName: typeof obj.displayName === 'string' ? obj.displayName : '',
      };
    }
    return null;
  } catch {
    return null;
  }
}

function saveStoredRoomSession(roomCode: string, session: StoredRoomSession): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(getRoomStorageKey(roomCode), JSON.stringify(session));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function clearStoredRoomSession(roomCode: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(getRoomStorageKey(roomCode));
  } catch {
    // Ignore storage errors
  }
}

function buildRoomWsUrl(roomCode: string): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/api/rooms/${encodeURIComponent(roomCode)}/ws`;
}

async function parseErrorResponse(
  res: Response,
  fallbackCode: string,
  fallbackMessage: string
): Promise<{ code: string; message: string }> {
  try {
    const data = (await res.json()) as { error?: unknown; message?: unknown };
    return {
      code: typeof data.error === 'string' ? data.error : fallbackCode,
      message: typeof data.message === 'string' ? data.message : fallbackMessage,
    };
  } catch {
    return { code: fallbackCode, message: fallbackMessage };
  }
}

/**
 * Verifies the host playtest passcode against `POST /api/playtest/verify` and persists
 * Full Set 1 unlock state in cookies + localStorage on success.
 */
export async function verifyHostPlaytestKey(
  passcode: string
): Promise<{ ok: boolean; code?: string; message?: string }> {
  let res: Response;
  try {
    res = await fetch('/api/playtest/verify', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ passcode: passcode.trim() }),
    });
  } catch {
    return {
      ok: false,
      code: 'NETWORK_ERROR',
      message: 'Could not reach the server to verify the playtest passcode.',
    };
  }

  if (!res.ok) {
    const errInfo = await parseErrorResponse(
      res,
      'INVALID_PLAYTEST_KEY',
      `Could not verify passcode (HTTP ${res.status}).`
    );
    return { ok: false, code: errInfo.code, message: errInfo.message };
  }

  saveHostPlaytestKey(passcode.trim());
  savePlaytestPreferences({
    playtestUnlocked: true,
    activeFormatPref: 'full',
  });
  return { ok: true };
}

/**
 * Creates a fresh authoritative room on the Workers backend (`POST /api/rooms`).
 */
export async function createOnlineRoom(
  opts?: CreateOnlineRoomOptions
): Promise<CreateOnlineRoomResult> {
  const format = opts?.format ?? PUBLIC_BETA_FORMAT;
  const inviteOnly = opts?.inviteOnly ?? format !== PUBLIC_BETA_FORMAT;
  const playtestKey =
    format !== PUBLIC_BETA_FORMAT || inviteOnly
      ? (opts?.hostPlaytestKey?.trim() || loadSavedHostPlaytestKey() || undefined)
      : undefined;

  let res: Response;
  try {
    res = await fetch('/api/rooms', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        format,
        inviteOnly,
        ...(playtestKey ? { playtestKey } : {}),
      }),
    });
  } catch {
    throw Object.assign(
      new Error('Could not reach the online server. Make sure the multiplayer Worker is running.'),
      { code: 'NETWORK_ERROR' }
    );
  }

  if (!res.ok) {
    const errInfo = await parseErrorResponse(
      res,
      'CREATE_ROOM_FAILED',
      `Failed to create room (HTTP ${res.status}).`
    );
    const isPlaytestAuthError =
      res.status === 401 ||
      res.status === 403 ||
      errInfo.code === 'PLAYTEST_KEY_REQUIRED' ||
      errInfo.code === 'INVALID_PLAYTEST_KEY' ||
      errInfo.code === 'PLAYTEST_AUTH_REQUIRED';
    if (isPlaytestAuthError) {
      saveHostPlaytestKey(null);
      throw Object.assign(new Error(errInfo.message), { code: 'PLAYTEST_AUTH_REQUIRED' });
    }
    throw Object.assign(new Error(errInfo.message), { code: errInfo.code });
  }

  const body = (await res.json()) as {
    roomCode?: unknown;
    room?: unknown;
    inviteToken?: unknown;
  };
  if (typeof body.roomCode !== 'string' || !body.room || typeof body.room !== 'object') {
    throw Object.assign(new Error('Unexpected response from server when creating room.'), {
      code: 'INVALID_RESPONSE',
    });
  }

  const normalizedCode = body.roomCode.toUpperCase();
  const inviteToken =
    typeof body.inviteToken === 'string' && body.inviteToken.trim().length > 0
      ? body.inviteToken.trim()
      : null;

  if (inviteToken) {
    saveRoomInviteToken(normalizedCode, inviteToken);
  }

  return {
    roomCode: normalizedCode,
    room: body.room as RoomPublicState,
    inviteToken,
  };
}

async function checkRoomExists(
  roomCode: string,
  inviteToken?: string
): Promise<
  | { ok: true; room: RoomPublicState; inviteValid: boolean }
  | { ok: false; code: string; message: string }
> {
  const query = inviteToken ? `?invite=${encodeURIComponent(inviteToken)}` : '';
  let res: Response;
  try {
    res = await fetch(`/api/rooms/${encodeURIComponent(roomCode)}${query}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
  } catch {
    return {
      ok: false,
      code: 'NETWORK_ERROR',
      message: 'Could not reach the online server. Make sure the multiplayer Worker is running.',
    };
  }

  if (res.status === 404) {
    return {
      ok: false,
      code: 'ROOM_NOT_FOUND',
      message: `Room ${roomCode} was not found. Double-check the code or create a new room.`,
    };
  }

  if (!res.ok) {
    const errInfo = await parseErrorResponse(
      res,
      'ROOM_LOOKUP_FAILED',
      `Could not join room ${roomCode} (HTTP ${res.status}).`
    );
    return { ok: false, code: errInfo.code, message: errInfo.message };
  }

  try {
    const data = (await res.json()) as {
      exists?: unknown;
      room?: unknown;
      inviteValid?: unknown;
    };
    if (data.exists !== true || !data.room || typeof data.room !== 'object') {
      return {
        ok: false,
        code: 'ROOM_NOT_FOUND',
        message: `Room ${roomCode} was not found.`,
      };
    }
    return {
      ok: true,
      room: data.room as RoomPublicState,
      inviteValid: data.inviteValid !== false,
    };
  } catch {
    return {
      ok: false,
      code: 'INVALID_RESPONSE',
      message: 'Unexpected response while checking room status.',
    };
  }
}

export function useOnlineRoomController(): OnlineRoomController {
  const [roomCode, setRoomCode] = useState<string | null>(null);
  const [inviteToken, setInviteToken] = useState<string | null>(null);
  const [seat, setSeat] = useState<RoomSeat | null>(null);
  const [room, setRoom] = useState<RoomPublicState | null>(null);
  const [matchState, setMatchState] = useState<MatchState | null>(null);
  const [opponentPromptLabel, setOpponentPromptLabel] = useState<string | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('disconnected');
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastErrorCode, setLastErrorCode] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const pingTimerRef = useRef<number | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const connectionGenRef = useRef<number>(0);
  const reconnectAttemptRef = useRef<number>(0);
  const manualLeaveRef = useRef<boolean>(false);
  const fatalErrorRef = useRef<boolean>(false);
  const activeTargetRef = useRef<ActiveConnectionTarget | null>(null);
  const seatRef = useRef<RoomSeat | null>(null);
  const lastSnapshotSeqRef = useRef<number>(-1);
  const lastSnapshotRoomRef = useRef<string | null>(null);
  const clientSeqRef = useRef<number>(0);

  const clearTimers = useCallback(() => {
    if (pingTimerRef.current !== null) {
      window.clearInterval(pingTimerRef.current);
      pingTimerRef.current = null;
    }
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const closeActiveSocket = useCallback(() => {
    clearTimers();
    const sock = wsRef.current;
    wsRef.current = null;
    if (sock) {
      sock.onopen = null;
      sock.onmessage = null;
      sock.onerror = null;
      sock.onclose = null;
      try {
        if (sock.readyState === WebSocket.OPEN || sock.readyState === WebSocket.CONNECTING) {
          sock.close(1000, 'Client closing');
        }
      } catch {
        // Ignore close errors
      }
    }
  }, [clearTimers]);

  const sendRaw = useCallback((msg: ClientToServerMessage): boolean => {
    const sock = wsRef.current;
    if (!sock || sock.readyState !== WebSocket.OPEN) {
      return false;
    }
    try {
      sock.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }, []);

  const openSocketForTarget = useCallback(
    (target: ActiveConnectionTarget, isReconnect: boolean) => {
      closeActiveSocket();

      const gen = ++connectionGenRef.current;
      activeTargetRef.current = target;
      setConnectionStatus(isReconnect ? 'reconnecting' : 'connecting');

      let ws: WebSocket;
      try {
        ws = new WebSocket(buildRoomWsUrl(target.roomCode));
      } catch {
        setConnectionStatus('disconnected');
        setIsBusy(false);
        setError('Could not open WebSocket connection.');
        setLastErrorCode('WS_INIT_FAILED');
        return;
      }

      wsRef.current = ws;

      ws.onopen = () => {
        if (gen !== connectionGenRef.current) {
          try {
            ws.close(1000, 'Stale connection');
          } catch {
            // Ignore
          }
          return;
        }

        reconnectAttemptRef.current = 0;

        // Read reconnect token for player seats (never hijack a player seat when explicitly spectating)
        const stored =
          target.preferredSeat === 'SPECTATOR'
            ? null
            : loadStoredRoomSession(target.roomCode);

        const savedPrefs = loadPlaytestPreferences();
        const joinMsg: Extract<ClientToServerMessage, { type: 'JOIN' }> = {
          type: 'JOIN',
          holdPriority: savedPrefs.holdPriority,
        };
        if (target.displayName.trim()) {
          joinMsg.displayName = target.displayName.trim().slice(0, 24);
        }
        if (target.preferredSeat) {
          joinMsg.preferredSeat = target.preferredSeat;
        }
        if (stored?.reconnectToken) {
          joinMsg.reconnectToken = stored.reconnectToken;
        }
        if (target.inviteToken) {
          joinMsg.inviteToken = target.inviteToken;
        }

        try {
          ws.send(JSON.stringify(joinMsg));
        } catch {
          // Will trigger onclose -> reconnect
        }

        // Start 25s heartbeat ping while connected
        if (pingTimerRef.current !== null) {
          window.clearInterval(pingTimerRef.current);
        }
        pingTimerRef.current = window.setInterval(() => {
          if (gen !== connectionGenRef.current) return;
          if (ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(JSON.stringify({ type: 'PING', ts: Date.now() }));
            } catch {
              // Ignore
            }
          }
        }, HEARTBEAT_INTERVAL_MS);
      };

      ws.onmessage = (event) => {
        if (gen !== connectionGenRef.current) return;
        if (typeof event.data !== 'string') return;
        const msg = parseServerMessage(event.data);
        if (!msg) return;

        switch (msg.type) {
          case 'WELCOME': {
            seatRef.current = msg.seat;
            setRoomCode(msg.roomCode);
            setSeat(msg.seat);
            setRoom(msg.room);
            setConnectionStatus('connected');
            setIsBusy(false);
            setError(null);
            setLastErrorCode(null);

            const resolvedInvite =
              target.inviteToken ?? loadSavedRoomInviteToken(msg.roomCode) ?? null;
            setInviteToken(resolvedInvite);
            if (resolvedInvite) {
              saveRoomInviteToken(msg.roomCode, resolvedInvite);
            }

            // Invited players entering a server-authorized Full/Invite-Only room automatically unlock Full Playtest locally
            if (msg.room.inviteOnly || msg.room.format !== PUBLIC_BETA_FORMAT) {
              savePlaytestPreferences({
                playtestUnlocked: true,
                activeFormatPref: msg.room.format,
              });
            }

            if ((msg.seat === 'P1' || msg.seat === 'P2') && msg.reconnectToken) {
              const effectiveName =
                msg.room.players[msg.seat]?.displayName ?? target.displayName;
              saveStoredRoomSession(msg.roomCode, {
                seat: msg.seat,
                reconnectToken: msg.reconnectToken,
                displayName: effectiveName,
              });
              activeTargetRef.current = {
                roomCode: msg.roomCode,
                displayName: effectiveName,
                preferredSeat: msg.seat,
                inviteToken: resolvedInvite ?? undefined,
              };
            }
            break;
          }

          case 'ROOM_UPDATE': {
            setRoom(msg.room);
            if (msg.room.phase === 'LOBBY') {
              setMatchState(null);
              setOpponentPromptLabel(null);
            }
            break;
          }

          case 'STATE_SNAPSHOT': {
            const sameRoom = lastSnapshotRoomRef.current === msg.room.roomCode;
            if (sameRoom && msg.seq < lastSnapshotSeqRef.current) {
              break;
            }
            lastSnapshotRoomRef.current = msg.room.roomCode;
            lastSnapshotSeqRef.current = msg.seq;
            setRoom(msg.room);
            setMatchState(msg.state);
            setOpponentPromptLabel(msg.opponentPromptLabel);
            setError(null);
            setLastErrorCode(null);
            break;
          }

          case 'ERROR': {
            setError(msg.message);
            setLastErrorCode(msg.code);
            setIsBusy(false);

            if (FATAL_ERROR_CODES.has(msg.code)) {
              fatalErrorRef.current = true;
              if (msg.code === 'ROOM_NOT_FOUND') {
                clearStoredRoomSession(target.roomCode);
              }
              // If rejected before joining a seat (e.g. ROOM_FULL or INVITE_REQUIRED), reset back to entry state
              if (seatRef.current === null) {
                closeActiveSocket();
                setRoomCode(null);
                setInviteToken(null);
                setRoom(null);
                setMatchState(null);
                setOpponentPromptLabel(null);
                setConnectionStatus('disconnected');
              }
            }
            break;
          }

          case 'PONG':
            break;
        }
      };

      ws.onerror = () => {
        // Browsers always follow onerror with onclose; let onclose drive reconnect cleanly
      };

      ws.onclose = (ev) => {
        if (gen !== connectionGenRef.current) return;
        clearTimers();
        wsRef.current = null;
        setIsBusy(false);

        if (manualLeaveRef.current || fatalErrorRef.current) {
          setConnectionStatus('disconnected');
          return;
        }

        // Server explicitly indicated room missing or seat taken over in another tab
        if (ev.code === 4004) {
          fatalErrorRef.current = true;
          clearStoredRoomSession(target.roomCode);
          setConnectionStatus('disconnected');
          setError('Room no longer exists.');
          setLastErrorCode('ROOM_NOT_FOUND');
          return;
        }

        if (ev.code === 4000) {
          fatalErrorRef.current = true;
          setConnectionStatus('disconnected');
          setError('This seat was reclaimed by a newer browser tab or window.');
          setLastErrorCode('SEAT_SUPERSEDED');
          return;
        }

        // Unexpected disconnect: bounded exponential backoff (1s -> 2s -> 4s -> 8s, max 6 attempts)
        const attempt = reconnectAttemptRef.current;
        if (attempt >= MAX_RECONNECT_ATTEMPTS) {
          setConnectionStatus('disconnected');
          setError('Lost connection to the match room. Click Reconnect to try again.');
          setLastErrorCode('DISCONNECTED');
          return;
        }

        const delayMs = RECONNECT_BACKOFF_MS[attempt];
        reconnectAttemptRef.current = attempt + 1;
        setConnectionStatus('reconnecting');

        reconnectTimerRef.current = window.setTimeout(() => {
          if (gen !== connectionGenRef.current || manualLeaveRef.current || fatalErrorRef.current) {
            return;
          }
          const latestTarget = activeTargetRef.current;
          if (latestTarget) {
            openSocketForTarget(latestTarget, true);
          }
        }, delayMs);
      };
    },
    [clearTimers, closeActiveSocket]
  );

  // Clean unmount teardown (React StrictMode safe)
  useEffect(() => {
    return () => {
      connectionGenRef.current += 1;
      closeActiveSocket();
    };
  }, [closeActiveSocket]);

  const createAndJoin = useCallback(
    async (displayName: string, opts?: CreateOnlineRoomOptions) => {
      const trimmedName = displayName.trim().slice(0, 24);
      savePlayerName(trimmedName);

      closeActiveSocket();
      const opGen = ++connectionGenRef.current;

      manualLeaveRef.current = false;
      fatalErrorRef.current = false;
      reconnectAttemptRef.current = 0;
      seatRef.current = null;
      lastSnapshotSeqRef.current = -1;
      lastSnapshotRoomRef.current = null;

      setIsBusy(true);
      setError(null);
      setLastErrorCode(null);

      try {
        const created = await createOnlineRoom(opts);
        if (opGen !== connectionGenRef.current) return;

        setRoomCode(created.roomCode);
        setInviteToken(created.inviteToken);
        setRoom(created.room);
        setMatchState(null);
        setOpponentPromptLabel(null);

        openSocketForTarget(
          {
            roomCode: created.roomCode,
            displayName: trimmedName,
            preferredSeat: 'P1',
            inviteToken: created.inviteToken ?? undefined,
          },
          false
        );
      } catch (err) {
        if (opGen !== connectionGenRef.current) return;
        setIsBusy(false);
        setConnectionStatus('disconnected');
        const errCode =
          typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string'
            ? err.code
            : 'CREATE_ROOM_FAILED';
        setError(err instanceof Error ? err.message : 'Failed to create room.');
        setLastErrorCode(errCode);
      }
    },
    [closeActiveSocket, openSocketForTarget]
  );

  const joinRoom = useCallback(
    async (
      rawCode: string,
      displayName: string,
      preferredSeat?: RoomSeat,
      explicitInviteToken?: string | null
    ) => {
      const code = normalizeRoomCodeInput(rawCode);
      if (!ROOM_CODE_PATTERN.test(code)) {
        setError('Enter a valid room code (4–12 letters or numbers).');
        setLastErrorCode('INVALID_ROOM_CODE');
        return;
      }

      const trimmedName = displayName.trim().slice(0, 24);
      if (trimmedName) {
        savePlayerName(trimmedName);
      }

      const effectiveInviteToken =
        explicitInviteToken?.trim() || loadSavedRoomInviteToken(code) || undefined;

      closeActiveSocket();
      const opGen = ++connectionGenRef.current;

      manualLeaveRef.current = false;
      fatalErrorRef.current = false;
      reconnectAttemptRef.current = 0;
      seatRef.current = null;
      lastSnapshotSeqRef.current = -1;
      lastSnapshotRoomRef.current = null;

      setIsBusy(true);
      setError(null);
      setLastErrorCode(null);

      // Verify room exists before WebSocket upgrade so missing or invite-gated rooms report cleanly
      const check = await checkRoomExists(code, effectiveInviteToken);
      if (opGen !== connectionGenRef.current) return;

      if (!check.ok) {
        if (check.code === 'ROOM_NOT_FOUND') {
          clearStoredRoomSession(code);
        }
        setIsBusy(false);
        setConnectionStatus('disconnected');
        setError(check.message);
        setLastErrorCode(check.code);
        return;
      }

      const storedSession =
        preferredSeat === 'SPECTATOR' ? null : loadStoredRoomSession(code);
      if (check.room.inviteOnly && !check.inviteValid && !storedSession?.reconnectToken) {
        setIsBusy(false);
        setConnectionStatus('disconnected');
        setError(
          'This is an invite-only playtest room. Open the full invite link shared by the room host.'
        );
        setLastErrorCode('INVITE_REQUIRED');
        return;
      }

      if (effectiveInviteToken && check.inviteValid) {
        saveRoomInviteToken(code, effectiveInviteToken);
      }

      setRoomCode(code);
      setInviteToken(effectiveInviteToken ?? null);
      setRoom(check.room);
      setMatchState(null);
      setOpponentPromptLabel(null);

      openSocketForTarget(
        {
          roomCode: code,
          displayName: trimmedName,
          preferredSeat,
          inviteToken: effectiveInviteToken,
        },
        false
      );
    },
    [closeActiveSocket, openSocketForTarget]
  );

  const reconnect = useCallback(() => {
    const target = activeTargetRef.current;
    if (!target) return;
    manualLeaveRef.current = false;
    fatalErrorRef.current = false;
    reconnectAttemptRef.current = 0;
    setError(null);
    setLastErrorCode(null);
    openSocketForTarget(target, true);
  }, [openSocketForTarget]);

  const leaveRoom = useCallback(() => {
    manualLeaveRef.current = true;
    fatalErrorRef.current = false;
    connectionGenRef.current += 1;
    activeTargetRef.current = null;
    seatRef.current = null;
    lastSnapshotSeqRef.current = -1;
    lastSnapshotRoomRef.current = null;
    closeActiveSocket();

    setRoomCode(null);
    setInviteToken(null);
    setSeat(null);
    setRoom(null);
    setMatchState(null);
    setOpponentPromptLabel(null);
    setConnectionStatus('disconnected');
    setIsBusy(false);
    setError(null);
    setLastErrorCode(null);
  }, [closeActiveSocket]);

  const submitDeck = useCallback(
    (deck: DeckList) => {
      setError(null);
      setLastErrorCode(null);
      if (!sendRaw({ type: 'SUBMIT_DECK', deck })) {
        setError('Not connected to room. Waiting to reconnect…');
        setLastErrorCode('NOT_CONNECTED');
      }
    },
    [sendRaw]
  );

  const setReady = useCallback(
    (ready: boolean) => {
      setError(null);
      setLastErrorCode(null);
      if (!sendRaw({ type: 'SET_READY', ready })) {
        setError('Not connected to room. Waiting to reconnect…');
        setLastErrorCode('NOT_CONNECTED');
      }
    },
    [sendRaw]
  );

  const startMatch = useCallback(() => {
    setError(null);
    setLastErrorCode(null);
    if (!sendRaw({ type: 'START_MATCH' })) {
      setError('Not connected to room. Waiting to reconnect…');
      setLastErrorCode('NOT_CONNECTED');
    }
  }, [sendRaw]);

  const setFirstPlayerPref = useCallback(
    (firstPlayerPref: FirstPlayerPreference) => {
      setError(null);
      setLastErrorCode(null);
      sendRaw({ type: 'SET_FIRST_PLAYER', firstPlayerPref });
    },
    [sendRaw]
  );

  const setHoldPriority = useCallback(
    (holdPriority: boolean) => {
      savePlaytestPreferences({ holdPriority });
      sendRaw({ type: 'SET_HOLD_PRIORITY', holdPriority });
    },
    [sendRaw]
  );

  const dispatch = useCallback(
    (action: MatchAction) => {
      clientSeqRef.current += 1;
      if (!sendRaw({ type: 'DISPATCH_ACTION', action, clientSeq: clientSeqRef.current })) {
        setError('Connection lost — waiting to reconnect before sending actions.');
        setLastErrorCode('NOT_CONNECTED');
      }
    },
    [sendRaw]
  );

  const concede = useCallback(() => {
    sendRaw({ type: 'CONCEDE' });
  }, [sendRaw]);

  const requestRematch = useCallback(() => {
    sendRaw({ type: 'REQUEST_REMATCH' });
  }, [sendRaw]);

  const returnToLobby = useCallback(() => {
    sendRaw({ type: 'RETURN_TO_LOBBY' });
  }, [sendRaw]);

  const clearError = useCallback(() => {
    setError(null);
    setLastErrorCode(null);
  }, []);

  const matchController = useMemo<MatchController | null>(() => {
    if ((seat !== 'P1' && seat !== 'P2') || !matchState || !room) {
      return null;
    }
    const oppSeat = otherPlayer(seat);
    const p1Name = room.players.P1?.displayName ?? matchState.players.P1.name;
    const p2Name = room.players.P2?.displayName ?? matchState.players.P2.name;

    return {
      state: matchState,
      viewerSeat: seat,
      mode: 'online-1v1',
      roomCode: room.roomCode,
      roomFormat: room.format,
      roomInviteOnly: room.inviteOnly,
      connectionStatus,
      opponentConnected: room.players[oppSeat]?.connected ?? false,
      opponentPromptLabel,
      playerNames: { P1: p1Name, P2: p2Name },
      holdPriority: room.players[seat]?.holdPriority ?? false,
      onSetHoldPriority: setHoldPriority,
      rematchVotes: room.rematchVotes,
      dispatch,
      canUndo: false,
      onConcede: concede,
      onRematch: requestRematch,
      onReturnToLobby: returnToLobby,
      onExitMatch: leaveRoom,
    };
  }, [
    seat,
    matchState,
    room,
    connectionStatus,
    opponentPromptLabel,
    setHoldPriority,
    dispatch,
    concede,
    requestRematch,
    returnToLobby,
    leaveRoom,
  ]);

  const spectatorController = useMemo<MatchController | null>(() => {
    if (seat !== 'SPECTATOR' || !matchState || !room) {
      return null;
    }
    const p1Name = room.players.P1?.displayName ?? matchState.players.P1.name;
    const p2Name = room.players.P2?.displayName ?? matchState.players.P2.name;

    return {
      state: matchState,
      viewerSeat: 'P1',
      mode: 'online-1v1',
      roomCode: room.roomCode,
      roomFormat: room.format,
      roomInviteOnly: room.inviteOnly,
      connectionStatus,
      opponentConnected: room.players.P2?.connected ?? false,
      opponentPromptLabel,
      playerNames: { P1: p1Name, P2: p2Name },
      dispatch: () => {},
      canUndo: false,
      onExitMatch: leaveRoom,
    };
  }, [seat, matchState, room, connectionStatus, opponentPromptLabel, leaveRoom]);

  return {
    roomCode,
    inviteToken,
    seat,
    room,
    matchState,
    opponentPromptLabel,
    connectionStatus,
    isBusy,
    error,
    lastErrorCode,
    matchController,
    spectatorController,
    createAndJoin,
    joinRoom,
    reconnect,
    leaveRoom,
    submitDeck,
    setReady,
    startMatch,
    setFirstPlayerPref,
    setHoldPriority,
    dispatch,
    concede,
    requestRematch,
    returnToLobby,
    clearError,
  };
}
