import { DurableObject } from 'cloudflare:workers';
import { createSeedDataset } from '../src/data/tabs';
import { PUBLIC_BETA_FORMAT } from '../src/engine/decks';
import type { CardDefinition, ReleaseFormatId } from '../src/engine/types';
import {
  parseClientMessage,
  type RoomPublicState,
  type RoomSeat,
  type ServerToClientMessage,
} from '../src/net/protocol';
import {
  buildSeatSnapshot,
  concedeMatch,
  createRoom,
  disconnectSeat,
  dispatchRoomAction,
  joinRoom,
  normalizeStoredRoom,
  requestRematch,
  returnToLobby,
  setFirstPlayerPref,
  setHoldPriority,
  setReady,
  startRoomMatch,
  submitDeck,
  toRoomPublicState,
  verifyRoomInviteToken,
  type AuthoritativeRoomData,
  type RoomBroadcastKind,
} from '../src/net/roomEngine';

const ROOM_STORAGE_KEY = 'room';
const ROOM_IDLE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours of inactivity

interface SocketAttachment {
  connId: string;
  seat: RoomSeat | null;
}

/**
 * Immutable read-only card catalog cached lazily once per Worker isolate.
 */
let cachedCardCatalog: Map<string, CardDefinition> | null = null;

function getCardCatalog(): Map<string, CardDefinition> {
  if (!cachedCardCatalog) {
    const dataset = createSeedDataset();
    cachedCardCatalog = new Map<string, CardDefinition>(
      dataset.cards.map((card) => [card.id, card])
    );
  }
  return cachedCardCatalog;
}

function generateCryptoSeed(): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return (buf[0] & 0x7fffffff) || 1;
}

function generateCryptoHexToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export class MatchRoomDO extends DurableObject<Env> {
  private room: AuthoritativeRoomData | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      const stored = await this.ctx.storage.get<AuthoritativeRoomData>(ROOM_STORAGE_KEY);
      this.room = stored ? normalizeStoredRoom(stored) : null;
    });
  }

  /**
   * RPC: Initializes a fresh room if one does not already exist in this DO instance.
   */
  async initializeRoom(
    roomCode: string,
    options?: { format?: ReleaseFormatId; inviteOnly?: boolean }
  ): Promise<{ created: boolean; room: RoomPublicState; inviteToken: string | null }> {
    if (this.room) {
      return {
        created: false,
        room: toRoomPublicState(this.room),
        inviteToken: null,
      };
    }

    const format: ReleaseFormatId = options?.format ?? PUBLIC_BETA_FORMAT;
    const inviteOnly = Boolean(options?.inviteOnly);
    const inviteToken = inviteOnly ? generateCryptoHexToken() : null;

    const freshRoom = createRoom(roomCode, Date.now(), {
      format,
      inviteOnly,
      inviteToken,
    });
    await this.ctx.storage.put(ROOM_STORAGE_KEY, freshRoom);
    await this.ctx.storage.setAlarm(Date.now() + ROOM_IDLE_TTL_MS);
    this.room = freshRoom;

    return {
      created: true,
      room: toRoomPublicState(freshRoom),
      inviteToken,
    };
  }

  /**
   * RPC: Returns public lobby/room metadata for HTTP room lookup and verifies optional invite token.
   */
  async getRoomSummary(
    inviteToken?: string | null
  ): Promise<{ exists: boolean; room: RoomPublicState | null; inviteValid: boolean }> {
    if (!this.room) {
      return { exists: false, room: null, inviteValid: false };
    }
    return {
      exists: true,
      room: toRoomPublicState(this.room),
      inviteValid: verifyRoomInviteToken(this.room, inviteToken),
    };
  }

  /**
   * Automatic room TTL cleanup after 24 hours of zero connected WebSockets.
   */
  async alarm(): Promise<void> {
    if (this.ctx.getWebSockets().length > 0) {
      await this.ctx.storage.setAlarm(Date.now() + ROOM_IDLE_TTL_MS);
      return;
    }
    const expiredCode = this.room?.roomCode ?? null;
    await this.ctx.storage.deleteAll();
    this.room = null;
    if (expiredCode) {
      console.log(
        JSON.stringify({
          event: 'room_expired_ttl',
          roomCode: expiredCode,
        })
      );
    }
  }

  /**
   * HTTP entrypoint used strictly for WebSocket upgrades via Hibernation API.
   */
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return Response.json(
        { error: 'UPGRADE_REQUIRED', message: 'Expected WebSocket upgrade request.' },
        { status: 426 }
      );
    }

    if (!this.room) {
      return Response.json(
        { error: 'ROOM_NOT_FOUND', message: 'Match room does not exist.' },
        { status: 404 }
      );
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    this.ctx.acceptWebSocket(server);
    const attachment: SocketAttachment = {
      connId: crypto.randomUUID(),
      seat: null,
    };
    server.serializeAttachment(attachment);

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const raw =
      typeof message === 'string' ? message : new TextDecoder().decode(message);

    const parsed = parseClientMessage(raw);
    if (!parsed) {
      this.sendMessage(ws, {
        type: 'ERROR',
        code: 'INVALID_MESSAGE',
        message: 'Malformed or unsupported client message.',
      });
      return;
    }

    if (parsed.type === 'PING') {
      this.sendMessage(ws, { type: 'PONG', ts: parsed.ts });
      return;
    }

    if (!this.room) {
      this.sendMessage(ws, {
        type: 'ERROR',
        code: 'ROOM_NOT_FOUND',
        message: 'Room no longer exists.',
      });
      this.safeClose(ws, 4004, 'Room not found');
      return;
    }

    const attachment = this.readAttachment(ws);

    if (parsed.type === 'JOIN') {
      await this.handleJoin(ws, attachment, parsed);
      return;
    }

    if (!attachment.seat) {
      this.sendMessage(ws, {
        type: 'ERROR',
        code: 'NOT_JOINED',
        message: 'Send a JOIN message before sending room actions.',
      });
      return;
    }

    const seat = attachment.seat;
    const catalog = getCardCatalog();

    switch (parsed.type) {
      case 'SUBMIT_DECK': {
        const res = submitDeck(this.room, seat, parsed.deck, catalog);
        await this.applyResult(ws, res);
        return;
      }
      case 'SET_READY': {
        const res = setReady(this.room, seat, parsed.ready, catalog, generateCryptoSeed());
        await this.applyResult(ws, res);
        return;
      }
      case 'START_MATCH': {
        const res = startRoomMatch(this.room, seat, catalog, generateCryptoSeed());
        await this.applyResult(ws, res);
        return;
      }
      case 'SET_FIRST_PLAYER': {
        const res = setFirstPlayerPref(this.room, seat, parsed.firstPlayerPref);
        await this.applyResult(ws, res);
        return;
      }
      case 'SET_HOLD_PRIORITY': {
        const res = setHoldPriority(this.room, seat, parsed.holdPriority, catalog);
        await this.applyResult(ws, res);
        return;
      }
      case 'DISPATCH_ACTION': {
        const res = dispatchRoomAction(this.room, seat, parsed.action, catalog);
        await this.applyResult(ws, res);
        return;
      }
      case 'CONCEDE': {
        const res = concedeMatch(this.room, seat);
        await this.applyResult(ws, res);
        return;
      }
      case 'REQUEST_REMATCH': {
        const res = requestRematch(this.room, seat, catalog, generateCryptoSeed());
        await this.applyResult(ws, res);
        return;
      }
      case 'RETURN_TO_LOBBY': {
        const res = returnToLobby(this.room, seat);
        await this.applyResult(ws, res);
        return;
      }
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    await this.handleSocketDisconnect(ws);
  }

  async webSocketError(ws: WebSocket, error: unknown): Promise<void> {
    console.error(
      JSON.stringify({
        event: 'ws_error',
        roomCode: this.room?.roomCode ?? null,
        error: error instanceof Error ? error.message : String(error),
      })
    );
    await this.handleSocketDisconnect(ws);
  }

  private async handleJoin(
    ws: WebSocket,
    attachment: SocketAttachment,
    msg: Extract<ReturnType<typeof parseClientMessage>, { type: 'JOIN' }>
  ): Promise<void> {
    if (!this.room) return;

    // Idempotent re-join on the same already-bound socket
    if (attachment.seat !== null) {
      const token =
        attachment.seat === 'SPECTATOR'
          ? null
          : this.room.seats[attachment.seat]?.reconnectToken ?? null;
      this.sendMessage(ws, {
        type: 'WELCOME',
        roomCode: this.room.roomCode,
        seat: attachment.seat,
        reconnectToken: token,
        room: toRoomPublicState(this.room),
      });
      const snap = buildSeatSnapshot(this.room, attachment.seat);
      if (snap) this.sendMessage(ws, snap);
      return;
    }

    const res = joinRoom(this.room, {
      displayName: msg.displayName,
      preferredSeat: msg.preferredSeat,
      reconnectToken: msg.reconnectToken,
      inviteToken: msg.inviteToken,
      holdPriority: msg.holdPriority,
      newReconnectToken: generateCryptoHexToken(),
    });

    if (!res.ok) {
      this.sendMessage(ws, { type: 'ERROR', code: res.code, message: res.message });
      return;
    }

    // If reclaiming a player seat, supersede any stale socket holding that same seat
    if (res.seat === 'P1' || res.seat === 'P2') {
      for (const other of this.ctx.getWebSockets()) {
        if (other === ws) continue;
        const otherAtt = this.readAttachment(other);
        if (otherAtt.seat === res.seat) {
          other.serializeAttachment({ connId: otherAtt.connId, seat: null });
          this.safeClose(other, 4000, 'Seat reclaimed by newer connection');
        }
      }
    }

    const updatedAttachment: SocketAttachment = {
      connId: attachment.connId,
      seat: res.seat,
    };
    ws.serializeAttachment(updatedAttachment);

    const reconciledRoom: AuthoritativeRoomData = {
      ...res.room,
      spectatorCount: this.countLiveSpectators(),
    };

    // Persist first, cache second
    await this.ctx.storage.put(ROOM_STORAGE_KEY, reconciledRoom);
    await this.ctx.storage.setAlarm(Date.now() + ROOM_IDLE_TTL_MS);
    this.room = reconciledRoom;

    this.sendMessage(ws, {
      type: 'WELCOME',
      roomCode: reconciledRoom.roomCode,
      seat: res.seat,
      reconnectToken: res.reconnectToken,
      room: toRoomPublicState(reconciledRoom),
    });

    if (reconciledRoom.matchState) {
      const snap = buildSeatSnapshot(reconciledRoom, res.seat);
      if (snap) this.sendMessage(ws, snap);
    }

    this.broadcastToOthers(ws, res.broadcast === 'SNAPSHOT' ? 'ROOM_UPDATE' : res.broadcast);
  }

  private async applyResult(
    ws: WebSocket,
    res:
      | { ok: true; room: AuthoritativeRoomData; broadcast: RoomBroadcastKind }
      | { ok: false; code: string; message: string }
  ): Promise<void> {
    if (!res.ok) {
      this.sendMessage(ws, { type: 'ERROR', code: res.code, message: res.message });
      return;
    }

    const nextRoom: AuthoritativeRoomData = {
      ...res.room,
      spectatorCount: this.countLiveSpectators(),
    };

    // Persist first, cache second
    await this.ctx.storage.put(ROOM_STORAGE_KEY, nextRoom);
    await this.ctx.storage.setAlarm(Date.now() + ROOM_IDLE_TTL_MS);
    this.room = nextRoom;

    this.broadcastAll(res.broadcast);
  }

  private async handleSocketDisconnect(ws: WebSocket): Promise<void> {
    const att = this.readAttachment(ws);
    if (!att.seat || !this.room) {
      return;
    }

    // Clear seat on closing socket first so live counts exclude it
    ws.serializeAttachment({ connId: att.connId, seat: null });

    if (att.seat === 'P1' || att.seat === 'P2') {
      // Only mark disconnected if no other active socket holds this seat
      const stillHeld = this.ctx.getWebSockets().some((sock) => {
        if (sock === ws) return false;
        const sockAtt = this.readAttachment(sock);
        return sockAtt.connId !== att.connId && sockAtt.seat === att.seat;
      });
      if (stillHeld) return;
    }

    let nextRoom = disconnectSeat(this.room, att.seat);
    const liveSpectators = this.countLiveSpectators(ws);
    if (nextRoom.spectatorCount !== liveSpectators) {
      nextRoom = {
        ...nextRoom,
        spectatorCount: liveSpectators,
        version: nextRoom.version + 1,
      };
    }

    if (nextRoom === this.room) return;

    await this.ctx.storage.put(ROOM_STORAGE_KEY, nextRoom);
    await this.ctx.storage.setAlarm(Date.now() + ROOM_IDLE_TTL_MS);
    this.room = nextRoom;

    this.broadcastToOthers(ws, 'ROOM_UPDATE');
  }

  private broadcastAll(kind: RoomBroadcastKind): void {
    if (!this.room || kind === 'NONE') return;
    const publicRoom = toRoomPublicState(this.room);

    for (const sock of this.ctx.getWebSockets()) {
      const att = this.readAttachment(sock);
      if (!att.seat) continue;

      if (kind === 'SNAPSHOT' && this.room.matchState) {
        const snap = buildSeatSnapshot(this.room, att.seat);
        if (snap) {
          this.sendMessage(sock, snap);
          continue;
        }
      }
      this.sendMessage(sock, { type: 'ROOM_UPDATE', room: publicRoom });
    }
  }

  private broadcastToOthers(exclude: WebSocket, kind: RoomBroadcastKind): void {
    if (!this.room || kind === 'NONE') return;
    const publicRoom = toRoomPublicState(this.room);

    for (const sock of this.ctx.getWebSockets()) {
      if (sock === exclude) continue;
      const att = this.readAttachment(sock);
      if (!att.seat) continue;

      if (kind === 'SNAPSHOT' && this.room.matchState) {
        const snap = buildSeatSnapshot(this.room, att.seat);
        if (snap) {
          this.sendMessage(sock, snap);
          continue;
        }
      }
      this.sendMessage(sock, { type: 'ROOM_UPDATE', room: publicRoom });
    }
  }

  private countLiveSpectators(exclude?: WebSocket): number {
    let count = 0;
    for (const sock of this.ctx.getWebSockets()) {
      if (exclude && sock === exclude) continue;
      if (this.readAttachment(sock).seat === 'SPECTATOR') {
        count += 1;
      }
    }
    return count;
  }

  private readAttachment(ws: WebSocket): SocketAttachment {
    const raw = ws.deserializeAttachment() as SocketAttachment | null;
    if (raw && typeof raw.connId === 'string') {
      return raw;
    }
    return { connId: '', seat: null };
  }

  private sendMessage(ws: WebSocket, msg: ServerToClientMessage): void {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // Socket already closed or closing
    }
  }

  private safeClose(ws: WebSocket, code: number, reason: string): void {
    try {
      ws.close(code, reason);
    } catch {
      // Ignore already-closed socket
    }
  }
}
