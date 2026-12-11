import { MatchRoomDO } from './MatchRoomDO';

export { MatchRoomDO };

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const ROOM_CODE_LENGTH = 6;
const ROOM_CODE_PATTERN = /^[A-Z0-9]{4,12}$/;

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

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    try {
      // POST /api/rooms — create a fresh match room with a unique 6-character code
      if (pathname === '/api/rooms' && request.method === 'POST') {
        for (let attempt = 0; attempt < 5; attempt++) {
          const roomCode = generateRoomCode();
          const stub = env.MATCH_ROOMS.getByName(roomCode);
          const init = await stub.initializeRoom(roomCode);
          if (init.created) {
            console.log(
              JSON.stringify({
                event: 'room_created',
                roomCode,
              })
            );
            return Response.json(
              { roomCode, room: init.room },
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

      // GET /api/rooms/:code — check room existence & public lobby metadata
      const roomMatch = /^\/api\/rooms\/([^/]+)$/.exec(pathname);
      if (roomMatch && request.method === 'GET') {
        const roomCode = normalizeRoomCode(decodeURIComponent(roomMatch[1]));
        if (!roomCode) {
          return Response.json(
            { exists: false, room: null, error: 'INVALID_ROOM_CODE' },
            { status: 400 }
          );
        }
        const stub = env.MATCH_ROOMS.getByName(roomCode);
        const summary = await stub.getRoomSummary();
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
