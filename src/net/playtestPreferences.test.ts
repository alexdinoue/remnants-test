import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_WAVE_1_P1_DECK_ID,
  DEFAULT_WAVE_1_P2_DECK_ID,
  LEGACY_PLAYER_NAME_KEY,
  PREFS_COOKIE_NAME,
  loadPlaytestPreferences,
  loadSavedHostPlaytestKey,
  loadSavedRoomInviteToken,
  readCookieValue,
  resolveEffectiveReleaseFormat,
  saveHostPlaytestKey,
  savePlaytestPreferences,
  saveRoomInviteToken,
  type StorageBackendAdapter,
} from './playtestPreferences';

function createMemoryAdapter(): StorageBackendAdapter & {
  local: Map<string, string>;
  cookies: Map<string, string>;
} {
  const local = new Map<string, string>();
  const cookies = new Map<string, string>();

  return {
    local,
    cookies,
    getLocalItem: (key) => local.get(key) ?? null,
    setLocalItem: (key, val) => {
      local.set(key, val);
    },
    removeLocalItem: (key) => {
      local.delete(key);
    },
    getCookieString: () =>
      Array.from(cookies.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; '),
    setCookieString: (assignment) => {
      const firstSegment = assignment.split(';')[0] ?? '';
      const eq = firstSegment.indexOf('=');
      if (eq !== -1) {
        cookies.set(firstSegment.slice(0, eq).trim(), firstSegment.slice(eq + 1).trim());
      }
    },
  };
}

describe('playtestPreferences dual cookie + localStorage store', () => {
  it('defaults public visitors to Wave 1 and persists updates across both localStorage and cookies', () => {
    const adapter = createMemoryAdapter();
    const initial = loadPlaytestPreferences(adapter);
    assert.equal(initial.playtestUnlocked, false);
    assert.equal(initial.activeFormatPref, 'wave1');
    assert.equal(initial.holdPriority, false);
    assert.equal(resolveEffectiveReleaseFormat(initial, false), 'wave1');

    const updated = savePlaytestPreferences(
      {
        playerName: '  Alex  ',
        selectedP1DeckId: DEFAULT_WAVE_1_P1_DECK_ID,
        selectedP2DeckId: DEFAULT_WAVE_1_P2_DECK_ID,
        holdPriority: true,
        botStepDelayMs: 400,
        preferredLobbyMode: 'online',
      },
      adapter
    );

    assert.equal(updated.playerName, 'Alex');
    assert.equal(updated.holdPriority, true);
    assert.equal(updated.preferredLobbyMode, 'online');
    assert.equal(adapter.local.get(LEGACY_PLAYER_NAME_KEY), 'Alex');
    assert.ok(readCookieValue(adapter.getCookieString(), PREFS_COOKIE_NAME));

    // Clear localStorage completely and confirm cookie fallback seamlessly restores settings!
    adapter.local.clear();
    const recoveredFromCookie = loadPlaytestPreferences(adapter);
    assert.equal(recoveredFromCookie.playerName, 'Alex');
    assert.equal(recoveredFromCookie.selectedP1DeckId, DEFAULT_WAVE_1_P1_DECK_ID);
    assert.equal(recoveredFromCookie.holdPriority, true);
    assert.equal(recoveredFromCookie.botStepDelayMs, 400);
    assert.equal(recoveredFromCookie.preferredLobbyMode, 'online');
    assert.equal(adapter.local.get(LEGACY_PLAYER_NAME_KEY), 'Alex');
  });

  it('unlocks Full Set 1 format when playtestUnlocked is true while letting unlocked testers toggle Wave 1 preview', () => {
    const adapter = createMemoryAdapter();
    const unlocked = savePlaytestPreferences(
      { playtestUnlocked: true, activeFormatPref: 'full' },
      adapter
    );
    assert.equal(resolveEffectiveReleaseFormat(unlocked, false), 'full');

    const previewWave1 = savePlaytestPreferences({ activeFormatPref: 'wave1' }, adapter);
    assert.equal(previewWave1.playtestUnlocked, true);
    assert.equal(resolveEffectiveReleaseFormat(previewWave1, false), 'wave1');

    // Public visitor without unlock or dev tools is always pinned to wave1 even if activeFormatPref says full
    assert.equal(
      resolveEffectiveReleaseFormat({ playtestUnlocked: false, activeFormatPref: 'full' }, false),
      'wave1'
    );
  });

  it('stores and retrieves host playtest key and bounded per-room invite tokens cleanly', () => {
    const adapter = createMemoryAdapter();
    assert.equal(loadSavedHostPlaytestKey(adapter), null);
    saveHostPlaytestKey('  my-secret-pass  ', adapter);
    assert.equal(loadSavedHostPlaytestKey(adapter), 'my-secret-pass');

    saveRoomInviteToken('ab12cd', 'inv-token-99', adapter);
    assert.equal(loadSavedRoomInviteToken('AB12CD', adapter), 'inv-token-99');
    saveRoomInviteToken('AB12CD', null, adapter);
    assert.equal(loadSavedRoomInviteToken('AB12CD', adapter), null);
  });
});
