import { isReleaseFormatId, PUBLIC_BETA_FORMAT } from '../engine/decks';
import type { ReleaseFormatId } from '../engine/types';
import {
  BOT_BRAIN_OPTIONS,
  DEFAULT_BOT_BRAIN,
  resolveBotLabBrain,
  type BotLabBrain,
} from './matchController';

export const PREFS_STORAGE_KEY = 'remnants:prefs:v1';
export const PREFS_COOKIE_NAME = 'remnants_prefs_v1';
export const LEGACY_PLAYER_NAME_KEY = 'remnants:playerName';
export const HOST_PLAYTEST_KEY_STORAGE = 'remnants:hostPlaytestKey:v1';
export const ROOM_INVITES_STORAGE_KEY = 'remnants:roomInvites:v1';

const COOKIE_MAX_AGE_SECONDS = 365 * 24 * 60 * 60; // 1 year

/**
 * Default Wave 1 starter decks recommended by Track 3's Wave-1 balance audit
 * (100% {Kingdom, Sorcerers, Arena} cards with dead-even 50% H2H balance).
 */
export const DEFAULT_WAVE_1_P1_DECK_ID =
  'playtest-kg-l4-wave-1-even-kingdom-palisade-launch-legal';
export const DEFAULT_WAVE_1_P2_DECK_ID = 'playtest-agro-arena-kingdom';

export const DEFAULT_FULL_P1_DECK_ID = 'playtest-even-kingdom';
export const DEFAULT_FULL_P2_DECK_ID =
  'playtest-sr-l4-15-spell-overload-siphon-wraith-construct';

export type FirstPlayerPrefChoice = 'random' | 'P1' | 'P2';
export type PreferredLobbyMode = 'solo' | 'online';

export interface PlaytestPreferences {
  playerName: string;
  selectedP1DeckId: string;
  selectedP2DeckId: string;
  holdPriority: boolean;
  botBrain: BotLabBrain;
  p1BotBrain: BotLabBrain;
  p2BotBrain: BotLabBrain;
  botStepDelayMs: number;
  firstPlayerChoice: FirstPlayerPrefChoice;
  preferredLobbyMode: PreferredLobbyMode;
  playtestUnlocked: boolean;
  activeFormatPref: ReleaseFormatId;
}

export interface StorageBackendAdapter {
  getLocalItem: (key: string) => string | null;
  setLocalItem: (key: string, value: string) => void;
  removeLocalItem: (key: string) => void;
  getCookieString: () => string;
  setCookieString: (cookieAssignment: string) => void;
}

const DEFAULT_AI_P2_BRAIN: BotLabBrain =
  BOT_BRAIN_OPTIONS.find((opt) => opt.id === 'guideline')?.id ?? DEFAULT_BOT_BRAIN;

export function createDefaultPlaytestPreferences(): PlaytestPreferences {
  return {
    playerName: '',
    selectedP1DeckId: '',
    selectedP2DeckId: '',
    holdPriority: false,
    botBrain: DEFAULT_BOT_BRAIN,
    p1BotBrain: DEFAULT_BOT_BRAIN,
    p2BotBrain: DEFAULT_AI_P2_BRAIN,
    botStepDelayMs: 650,
    firstPlayerChoice: 'random',
    preferredLobbyMode: 'solo',
    playtestUnlocked: false,
    activeFormatPref: PUBLIC_BETA_FORMAT,
  };
}

function getBrowserAdapter(): StorageBackendAdapter {
  return {
    getLocalItem: (key: string) => {
      if (typeof window === 'undefined') return null;
      try {
        return window.localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    setLocalItem: (key: string, value: string) => {
      if (typeof window === 'undefined') return;
      try {
        window.localStorage.setItem(key, value);
      } catch {
        // Ignore storage quota or restricted context errors
      }
    },
    removeLocalItem: (key: string) => {
      if (typeof window === 'undefined') return;
      try {
        window.localStorage.removeItem(key);
      } catch {
        // Ignore restricted context errors
      }
    },
    getCookieString: () => {
      if (typeof document === 'undefined') return '';
      try {
        return document.cookie ?? '';
      } catch {
        return '';
      }
    },
    setCookieString: (cookieAssignment: string) => {
      if (typeof document === 'undefined') return;
      try {
        document.cookie = cookieAssignment;
      } catch {
        // Ignore cookie errors in sandboxed contexts
      }
    },
  };
}

export function readCookieValue(cookieHeader: string, cookieName: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';');
  for (const rawPart of parts) {
    const eqIdx = rawPart.indexOf('=');
    if (eqIdx === -1) continue;
    const key = rawPart.slice(0, eqIdx).trim();
    if (key !== cookieName) continue;
    const rawVal = rawPart.slice(eqIdx + 1).trim();
    try {
      return decodeURIComponent(rawVal);
    } catch {
      return rawVal;
    }
  }
  return null;
}

function buildCookieAssignment(name: string, value: string, maxAgeSeconds: number): string {
  const isHttps =
    typeof window !== 'undefined' && window.location?.protocol === 'https:';
  const secureAttr = isHttps ? '; Secure' : '';
  return `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAgeSeconds}; SameSite=Lax${secureAttr}`;
}

export function normalizePlaytestPreferences(
  raw: unknown,
  fallbackName = ''
): PlaytestPreferences {
  const defaults = createDefaultPlaytestPreferences();
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return {
      ...defaults,
      playerName: fallbackName.trim().slice(0, 24),
    };
  }

  const obj = raw as Record<string, unknown>;
  const playerName =
    typeof obj.playerName === 'string'
      ? obj.playerName.trim().slice(0, 24)
      : fallbackName.trim().slice(0, 24);
  const selectedP1DeckId =
    typeof obj.selectedP1DeckId === 'string' ? obj.selectedP1DeckId.slice(0, 128) : '';
  const selectedP2DeckId =
    typeof obj.selectedP2DeckId === 'string' ? obj.selectedP2DeckId.slice(0, 128) : '';
  const holdPriority = typeof obj.holdPriority === 'boolean' ? obj.holdPriority : false;
  const botBrain =
    typeof obj.botBrain === 'string' ? resolveBotLabBrain(obj.botBrain) : defaults.botBrain;
  const p1BotBrain =
    typeof obj.p1BotBrain === 'string'
      ? resolveBotLabBrain(obj.p1BotBrain)
      : defaults.p1BotBrain;
  const p2BotBrain =
    typeof obj.p2BotBrain === 'string'
      ? resolveBotLabBrain(obj.p2BotBrain)
      : defaults.p2BotBrain;
  const botStepDelayMs =
    typeof obj.botStepDelayMs === 'number' && Number.isFinite(obj.botStepDelayMs)
      ? Math.max(50, Math.min(5000, Math.round(obj.botStepDelayMs)))
      : defaults.botStepDelayMs;
  const firstPlayerChoice: FirstPlayerPrefChoice =
    obj.firstPlayerChoice === 'P1' ||
    obj.firstPlayerChoice === 'P2' ||
    obj.firstPlayerChoice === 'random'
      ? obj.firstPlayerChoice
      : 'random';
  const preferredLobbyMode: PreferredLobbyMode =
    obj.preferredLobbyMode === 'online' || obj.preferredLobbyMode === 'solo'
      ? obj.preferredLobbyMode
      : 'solo';
  const playtestUnlocked =
    typeof obj.playtestUnlocked === 'boolean' ? obj.playtestUnlocked : false;
  const activeFormatPref: ReleaseFormatId = isReleaseFormatId(obj.activeFormatPref)
    ? obj.activeFormatPref
    : playtestUnlocked
      ? 'full'
      : PUBLIC_BETA_FORMAT;

  return {
    playerName,
    selectedP1DeckId,
    selectedP2DeckId,
    holdPriority,
    botBrain,
    p1BotBrain,
    p2BotBrain,
    botStepDelayMs,
    firstPlayerChoice,
    preferredLobbyMode,
    playtestUnlocked,
    activeFormatPref,
  };
}

/**
 * Loads saved user preferences without login from `localStorage` with transparent cookie fallback.
 */
export function loadPlaytestPreferences(
  adapter: StorageBackendAdapter = getBrowserAdapter()
): PlaytestPreferences {
  const legacyName = adapter.getLocalItem(LEGACY_PLAYER_NAME_KEY) ?? '';
  const localRaw = adapter.getLocalItem(PREFS_STORAGE_KEY);
  const cookieRaw = readCookieValue(adapter.getCookieString(), PREFS_COOKIE_NAME);

  let parsed: unknown = null;
  let loadedFromCookieFallback = false;

  if (localRaw) {
    try {
      parsed = JSON.parse(localRaw);
    } catch {
      parsed = null;
    }
  }

  if (parsed === null && cookieRaw) {
    try {
      parsed = JSON.parse(cookieRaw);
      loadedFromCookieFallback = true;
    } catch {
      parsed = null;
    }
  }

  const normalized = normalizePlaytestPreferences(parsed, legacyName);

  // Re-hydrate localStorage if recovered solely from cookie
  if (loadedFromCookieFallback) {
    const serialized = JSON.stringify(normalized);
    adapter.setLocalItem(PREFS_STORAGE_KEY, serialized);
    if (normalized.playerName) {
      adapter.setLocalItem(LEGACY_PLAYER_NAME_KEY, normalized.playerName);
    }
  }

  return normalized;
}

/**
 * Saves partial or full playtest preferences to both `localStorage` and a 1-year `SameSite=Lax` cookie.
 */
export function savePlaytestPreferences(
  patch: Partial<PlaytestPreferences>,
  adapter: StorageBackendAdapter = getBrowserAdapter()
): PlaytestPreferences {
  const current = loadPlaytestPreferences(adapter);
  const merged = normalizePlaytestPreferences({ ...current, ...patch }, current.playerName);
  const serialized = JSON.stringify(merged);

  adapter.setLocalItem(PREFS_STORAGE_KEY, serialized);
  adapter.setCookieString(
    buildCookieAssignment(PREFS_COOKIE_NAME, serialized, COOKIE_MAX_AGE_SECONDS)
  );

  if (merged.playerName) {
    adapter.setLocalItem(LEGACY_PLAYER_NAME_KEY, merged.playerName);
  } else {
    adapter.removeLocalItem(LEGACY_PLAYER_NAME_KEY);
  }

  return merged;
}

/**
 * Resolves the active gameplay/catalog format for the current visitor:
 * - Public visitors default strictly to `PUBLIC_BETA_FORMAT` ('wave1': Kingdom · Sorcerers · Arena).
 * - Unlocked playtesters (via verified host passcode or friend room invite link) or dev-tools users
 *   use their saved `activeFormatPref` ('full' or 'wave1' preview).
 */
export function resolveEffectiveReleaseFormat(
  prefs: Pick<PlaytestPreferences, 'playtestUnlocked' | 'activeFormatPref'>,
  devToolsVisible = false
): ReleaseFormatId {
  if (prefs.playtestUnlocked || devToolsVisible) {
    return prefs.activeFormatPref;
  }
  return PUBLIC_BETA_FORMAT;
}

export function loadSavedHostPlaytestKey(
  adapter: StorageBackendAdapter = getBrowserAdapter()
): string | null {
  const raw = adapter.getLocalItem(HOST_PLAYTEST_KEY_STORAGE);
  const trimmed = raw?.trim() ?? '';
  return trimmed.length > 0 ? trimmed.slice(0, 128) : null;
}

export function saveHostPlaytestKey(
  key: string | null,
  adapter: StorageBackendAdapter = getBrowserAdapter()
): void {
  const trimmed = key?.trim() ?? '';
  if (trimmed.length > 0) {
    adapter.setLocalItem(HOST_PLAYTEST_KEY_STORAGE, trimmed.slice(0, 128));
  } else {
    adapter.removeLocalItem(HOST_PLAYTEST_KEY_STORAGE);
  }
}

export function loadSavedRoomInviteToken(
  roomCode: string,
  adapter: StorageBackendAdapter = getBrowserAdapter()
): string | null {
  const cleanCode = roomCode.trim().toUpperCase();
  if (!cleanCode) return null;
  const raw = adapter.getLocalItem(ROOM_INVITES_STORAGE_KEY);
  if (!raw) return null;
  try {
    const map = JSON.parse(raw) as unknown;
    if (typeof map !== 'object' || map === null || Array.isArray(map)) return null;
    const token = (map as Record<string, unknown>)[cleanCode];
    return typeof token === 'string' && token.trim().length > 0 ? token.trim() : null;
  } catch {
    return null;
  }
}

export function saveRoomInviteToken(
  roomCode: string,
  inviteToken: string | null,
  adapter: StorageBackendAdapter = getBrowserAdapter()
): void {
  const cleanCode = roomCode.trim().toUpperCase();
  if (!cleanCode) return;

  let map: Record<string, string> = {};
  const raw = adapter.getLocalItem(ROOM_INVITES_STORAGE_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof v === 'string' && v.length > 0) {
            map[k] = v;
          }
        }
      }
    } catch {
      map = {};
    }
  }

  const trimmedToken = inviteToken?.trim() ?? '';
  if (trimmedToken.length > 0) {
    map[cleanCode] = trimmedToken.slice(0, 128);
    // Bound stored invite map to the 20 most recent rooms
    const keys = Object.keys(map);
    if (keys.length > 20) {
      for (const oldKey of keys.slice(0, keys.length - 20)) {
        delete map[oldKey];
      }
    }
  } else {
    delete map[cleanCode];
  }

  adapter.setLocalItem(ROOM_INVITES_STORAGE_KEY, JSON.stringify(map));
}
