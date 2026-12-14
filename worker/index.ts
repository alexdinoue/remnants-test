import { isReleaseFormatId, PUBLIC_BETA_FORMAT } from '../src/engine/decks';
import type { ReleaseFormatId } from '../src/engine/types';
import { MatchRoomDO } from './MatchRoomDO';

export { MatchRoomDO };

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const ROOM_CODE_LENGTH = 6;
const ROOM_CODE_PATTERN = /^[A-Z0-9]{4,12}$/;
const MAX_JSON_BODY_BYTES = 4096;

function generateRoomCode(): string {
  const bytes = new Uint8Array(ROOM_CODE_LENGTH);
  crypto.getRandomValues(bytes);
  let code = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
    code += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
  }
  return code;
}

function normalizeRoomCode(raw: string): string | null {
  const cleaned = raw.trim().toUpperCase();
  return ROOM_CODE_PATTERN.test(cleaned) ? cleaned : null;
}

function isLocalDevHost(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

/**
 * Fixed-size SHA-256 + Web Crypto timingSafeEqual check so secret length is never leaked.
 */
async function timingSafeSecretMatch(provided: string, expected: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [providedHash, expectedHash] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(provided)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);
  if (typeof crypto.subtle.timingSafeEqual === 'function') {
    return crypto.subtle.timingSafeEqual(providedHash, expectedHash);
  }
  const a = new Uint8Array(providedHash);
  const b = new Uint8Array(expectedHash);
  let diff = a.byteLength ^ b.byteLength;
  const len = Math.min(a.byteLength, b.byteLength);
  for (let i = 0; i < len; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function authorizeHostPlaytestKey(
  url: URL,
  env: Env,
  providedKey: string | undefined
): Promise<
  | { ok: true }
  | { ok: false; status: number; code: string; message: string }
> {
  const configured = env.PLAYTEST_INVITE_SECRET?.trim() ?? '';
  if (configured.length === 0) {
    if (isLocalDevHost(url)) {
      return { ok: true };
    }
    return {
      ok: false,
      status: 503,
      code: 'PLAYTEST_SECRET_UNCONFIGURED',
      message:
        'Host playtest secret is not configured on the Worker yet. Run: npx.cmd wrangler secret put PLAYTEST_INVITE_SECRET',
    };
  }

  const candidate = providedKey?.trim() ?? '';
  if (!candidate) {
    return {
      ok: false,
      status: 401,
      code: 'PLAYTEST_KEY_REQUIRED',
      message: 'Enter the host playtest passcode to unlock full 8-faction playtest rooms.',
    };
  }

  const valid = await timingSafeSecretMatch(candidate, configured);
  if (!valid) {
    return {
      ok: false,
      status: 403,
      code: 'INVALID_PLAYTEST_KEY',
      message: 'Incorrect playtest passcode.',
    };
  }

  return { ok: true };
}

async function readBoundedJsonObject(
  request: Request
): Promise<
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; status: number; code: string; message: string }
> {
  const contentLength = Number(request.headers.get('Content-Length') ?? '0');
  if (Number.isFinite(contentLength) && contentLength > MAX_JSON_BODY_BYTES) {
    return {
      ok: false,
      status: 413,
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Request body exceeds allowed size.',
    };
  }

  if (!request.body) {
    return { ok: true, data: {} };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const step = await reader.read();
    if (step.done) break;
    total += step.value.byteLength;
    if (total > MAX_JSON_BODY_BYTES) {
      await reader.cancel();
      return {
        ok: false,
        status: 413,
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Request body exceeds allowed size.',
      };
    }
    chunks.push(step.value);
  }

  if (total === 0) {
    return { ok: true, data: {} };
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  const text = new TextDecoder().decode(merged).trim();
  if (!text) {
    return { ok: true, data: {} };
  }

  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_JSON',
        message: 'Expected a JSON object body.',
      };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  } catch {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_JSON',
      message: 'Malformed JSON body.',
    };
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    try {
      // POST /api/playtest/verify — verify host passcode to unlock Secret Playtest Area
      if (pathname === '/api/playtest/verify' && request.method === 'POST') {
        const bodyRes = await readBoundedJsonObject(request);
        if (!bodyRes.ok) {
          return Response.json(
            { ok: false, error: bodyRes.code, message: bodyRes.message },
            { status: bodyRes.status }
          );
        }
        const passcode =
          typeof bodyRes.data.passcode === 'string' ? bodyRes.data.passcode : undefined;
        const auth = await authorizeHostPlaytestKey(url, env, passcode);
        if (!auth.ok) {
          return Response.json(
            { ok: false, error: auth.code, message: auth.message },
            { status: auth.status }
          );
        }
        return Response.json({ ok: true }, { status: 200 });
      }

      // POST /api/rooms — create a fresh match room (Wave 1 public beta by default, or server-authorized Full/Invite-Only)
      if (pathname === '/api/rooms' && request.method === 'POST') {
        const bodyRes = await readBoundedJsonObject(request);
        if (!bodyRes.ok) {
          return Response.json(
            { error: bodyRes.code, message: bodyRes.message },
            { status: bodyRes.status }
          );
        }

        const rawFormat = bodyRes.data.format;
        let format: ReleaseFormatId = PUBLIC_BETA_FORMAT;
        if (rawFormat !== undefined) {
          if (!isReleaseFormatId(rawFormat)) {
            return Response.json(
              { error: 'INVALID_FORMAT', message: 'Unsupported release format.' },
              { status: 400 }
            );
          }
          format = rawFormat;
        }

        const inviteOnly =
          typeof bodyRes.data.inviteOnly === 'boolean'
            ? bodyRes.data.inviteOnly
            : format !== PUBLIC_BETA_FORMAT;

        if (format !== PUBLIC_BETA_FORMAT || inviteOnly) {
          const playtestKey =
            typeof bodyRes.data.playtestKey === 'string'
              ? bodyRes.data.playtestKey
              : undefined;
          const auth = await authorizeHostPlaytestKey(url, env, playtestKey);
          if (!auth.ok) {
            return Response.json(
              { error: auth.code, message: auth.message },
              { status: auth.status }
            );
          }
        }

        for (let attempt = 0; attempt < 5; attempt++) {
          const roomCode = generateRoomCode();
          const stub = env.MATCH_ROOMS.getByName(roomCode);
          const init = await stub.initializeRoom(roomCode, { format, inviteOnly });
          if (init.created) {
            console.log(
              JSON.stringify({
                event: 'room_created',
                roomCode,
                format,
                inviteOnly,
              })
            );
            return Response.json(
              {
                roomCode,
                room: init.room,
                ...(init.inviteToken ? { inviteToken: init.inviteToken } : {}),
              },
              { status: 201 }
            );
          }
        }
        return Response.json(
          { error: 'ROOM_ALLOCATION_FAILED', message: 'Failed to allocate a unique room code.' },
          { status: 503 }
        );
      }

      // GET /api/rooms/:code/ws — WebSocket upgrade into the MatchRoomDO
      const wsMatch = /^\/api\/rooms\/([^/]+)\/ws$/.exec(pathname);
      if (wsMatch) {
        if (request.method !== 'GET') {
          return Response.json(
            { error: 'METHOD_NOT_ALLOWED', message: 'Use GET with Upgrade: websocket.' },
            { status: 405 }
          );
        }
        if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
          return Response.json(
            { error: 'UPGRADE_REQUIRED', message: 'Expected Upgrade: websocket header.' },
            { status: 426 }
          );
        }
        const roomCode = normalizeRoomCode(decodeURIComponent(wsMatch[1]));
        if (!roomCode) {
          return Response.json(
            { error: 'INVALID_ROOM_CODE', message: 'Invalid room code format.' },
            { status: 400 }
          );
        }
        const stub = env.MATCH_ROOMS.getByName(roomCode);
        return stub.fetch(request);
      }

      // GET /api/rooms/:code — check room existence, public lobby metadata & optional invite token validity
      const roomMatch = /^\/api\/rooms\/([^/]+)$/.exec(pathname);
      if (roomMatch && request.method === 'GET') {
        const roomCode = normalizeRoomCode(decodeURIComponent(roomMatch[1]));
        if (!roomCode) {
          return Response.json(
            { exists: false, room: null, inviteValid: false, error: 'INVALID_ROOM_CODE' },
            { status: 400 }
          );
        }
        const inviteToken =
          url.searchParams.get('invite') ?? request.headers.get('X-Room-Invite') ?? null;
        const stub = env.MATCH_ROOMS.getByName(roomCode);
        const summary = await stub.getRoomSummary(inviteToken);
        return Response.json(summary, { status: summary.exists ? 200 : 404 });
      }

      // Reject unknown /api/* paths rather than falling through to SPA index.html
      if (pathname.startsWith('/api/')) {
        return Response.json(
          { error: 'NOT_FOUND', message: `Unknown API endpoint: ${pathname}` },
          { status: 404 }
        );
      }

      // Serve static SPA assets
      return env.ASSETS.fetch(request);
    } catch (error) {
      console.error(
        JSON.stringify({
          event: 'worker_error',
          method: request.method,
          path: pathname,
          error: error instanceof Error ? error.message : String(error),
        })
      );
      return Response.json(
        { error: 'INTERNAL_ERROR', message: 'Unexpected server error.' },
        { status: 500 }
      );
    }
  },
} satisfies ExportedHandler<Env>;
