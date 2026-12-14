interface Env {
  /**
   * Secret passphrase configured via `wrangler secret put PLAYTEST_INVITE_SECRET`
   * to authorize the Secret Playtest Area and Full-Set (All 8 Factions) Invite-Only Rooms.
   */
  PLAYTEST_INVITE_SECRET?: string;
}

interface SubtleCrypto {
  timingSafeEqual(a: ArrayBuffer | ArrayBufferView, b: ArrayBuffer | ArrayBufferView): boolean;
}
