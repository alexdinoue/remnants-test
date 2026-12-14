# Track 2 Handoff — Rules, Core Engine & Online 1v1 (`Remnants [2]`)

> **Read first:** `AGENTS.md`, `docs/tracks/README.md`, and `docs/CANON_RULINGS.md`.
> **Before editing Cloudflare Worker / DO files**, read `C:\Users\udons\.gemini\config\plugins\cloudflare\rules\workers.md` and the `workers-best-practices`, `durable-objects`, and `wrangler` skills.

## Scope & File Ownership
- **Write scope (exclusive):**
  - `src/engine/**` (core engine, `src/engine/cards/<faction>.ts`, `src/engine/projection.ts`, all engine tests)
  - `worker/**` (`worker/index.ts`, `worker/MatchRoomDO.ts`, `worker/env.d.ts`)
  - `src/net/**` (`protocol.ts`, `roomEngine.ts`, `roomEngine.test.ts`, `playtestPreferences.ts`, `playtestPreferences.test.ts`, `matchController.ts`, `useLocalBotController.ts`, `useOnlineRoomController.ts`)
  - `wrangler.jsonc`, `tsconfig.worker.json`, `worker-configuration.d.ts`
  - `docs/CANON_RULINGS.md`, `docs/tracks/rules-and-online/HANDOFF.md`
- **Do NOT edit:** `src/sim/**`, `src/data/**`, `src/components/**` (except coordinating tiny contract updates with Track 4 if `MatchController` changes).

## Current Baseline (Synced to `main`)
- **Rules Engine:**
  - All 8/8 factions (270 playable cards + 16 rules cards) scripted, tested (**262/262** repo tests passing), and guarded against card IDs in `src/engine/*.ts`.
  - **Staged Release Format Gating (`src/engine/decks.ts`, `src/engine/types.ts`):** `RELEASE_FORMATS` (`'wave1'`..`'wave5'` & `'full'`), `PUBLIC_BETA_FORMAT` (`'wave1'`: `Kingdom`, `Sorcerers`, `Arena` — 90 cards), `WAVE_1_FACTIONS`, `filterCardsByFormat`, `isDeckLegalInFormat`, and format-aware `validateDeck` / `getLegalCardsForDeck` / `autoFillDeckCards` (blocking off-wave LR0 splashes and unreleased loyalties in Wave 1).
  - **Balance Patch 2 (Dec 14, `docs/balance/BALANCE_PATCH_2_ZAL_DEC14.md`)**, **Balance Patch 1 (Dec 13, `docs/balance/BALANCE_PATCH_1_DEC13.md`)**, **`ZL005` Zal Merchant + `CNR01 [L2]` dual-face ruling**, + Dec 12–14 canonical rulings implemented (`docs/CANON_RULINGS.md`, `src/engine/canonRulings.test.ts`, `src/engine/auditFixes.test.ts`): `MC004` Drone Cannon `1` DMG; 12 Zal reworks/updates (`ZL001` permanent copy + 4 substring matchers, `ZL002` permanent all-faction `L0` + bipartite `X` stats + symmetrical card-effect immunity, `ZL003` `(Hand)` reveal + `2/2` 0-faction vs `1/1` Purity tokens, `ZL016` modal `C (Exh)` discard-1 player ping, `ZL017` Front `-1 ATK` all non-Zal, `ZL019` natural attacks + battle-only `1 ATK`, `ZL023` `up to 1`, `ZL024` another spell, `ZL026` `D (Auto)` discard-2 or self-destroy, `ZL027`/`ZL028` `Discard 1`, `ZL030` `Unique Spell` dual `E (Exh)` until next `End` + consecutive-turn lock); `ZL005` Zal Merchant checks `handOwner` Chronites `[L2]+` (`region: 'Past'` vs `'Future'`) and lets `actor` choose `Past` or `Future` when both are playable/affordable (auto-resolving the sole playable side to prevent fizzling mandatory plays), `SR015` Lockdown rework (`L3`, `SPD 2`, `(Hand)` Repliable stack/board Minion/Building cancel+silence & `G/R (Exh)` Drain 2 silence+freeze with consecutive-target lockout), `SR013` Numb Repliable `(Exh)` Drain 1 exhaust up to 3 `<=1 HP` minions, universal `ZL029` Subjugate outside-the-field `+1` discard tax (cost reductions unblocked; taxes free/facedown plays from hand/deck/discard/oblivion/orphans/banish while exempting on-field `Age`/`Revert`/`Headline`/`Replay`), `KG001` Firestorm `(Hand)` `Pay 1` & card-only `up to 1 card` final `E (Exh)` burn, `MC013` Defender `S (Auto): Heal up to 2 missing HP` (no `Initialize`), `MC006` Firewall `1` pre-battle damage, `MC020` Emergency Protocol `1` deck-top Drone, `GH019` Queen Beever `Region: Any`, `RA022` Wandering Spirit `—/—` `DUR 3` `(Play): Draw 1` (`RA011` requires HP stat), strict `(Re, Play)` flash-play check, `[convert in place] -> [put into hand]` field-to-MP order, immediate orphaned MP destruction (`SRR02`), `SR007` dormant `0/2` slot-occupying inactive lifecycle + Step 5 overkill preservation, single-pass `0-DUR` batch snapshotting (`CONTINUE_ZERO_DUR` `remainingCandidateIds`), and `GA #15` `(Auto)` sorting.
  - Strict board slot partition (`0..rowCap-1` regular slots vs `>= rowCap` non-slot & temporary overflow), unified banish-return (`returnBanishedEntryToBoard`), single-pass `0-DUR` batch snapshotting (`CONTINUE_ZERO_DUR` `remainingCandidateIds`, preventing `0-DUR <-> 0-DUR` Chronites re-flip loops and preserving queue priority ahead of `CONTINUE_END_PHASE` / `CONTINUE_PHASE_AUTOS`), `CONTINUE_PHASE_AUTOS` chaining, and `Experiment: Mirror` / Reanimate / free-play multi-Unique conflict prompts all verified.
  - `src/engine/projection.ts` enforces the canonical public-knowledge rule (flipped cardbacks, MP, and hand/board tokens stay public; unrevealed normal opponent hands, both decks, opponent prompts, `resolutionQueue`, `rngSeed`, and `history` are redacted).
- **Online 1v1 (LIVE on Cloudflare Workers!) & Local Bot Lab Controller:**
  - Deployed to Cloudflare (`remnants-tcg`) with `MatchRoomDO` (WebSocket Hibernation API + SQLite storage + rolling 24-hour inactivity TTL alarm cleanup), server-side format-aware `validateDeck` (`wave1` public beta rooms vs. `full` invite-only playtest rooms), Web Crypto `SHA-256` + `timingSafeEqual` host secret verification (`POST /api/playtest/verify` against `PLAYTEST_INVITE_SECRET` Wrangler secret, with localhost dev allowance), per-room cryptographic `inviteToken` (`?room=CODE&invite=TOKEN`) enforced on `JOIN` & `GET /api/rooms/:code`, post-game `RETURN_TO_LOBBY` so players can swap/import new decks between matches in the same room, seat ownership enforcement, Undo/Sandbox lockouts, reconnect tokens, Smart Auto-Pass with persisted per-seat `holdPriority`, Concede, 2-player Rematch, and Spectator projection.
  - `src/net/playtestPreferences.ts` persists player settings (`playerName`, `selectedP1DeckId`, `selectedP2DeckId`, `holdPriority`, Bot Lab brain selections, step speed, first-player choice, preferred lobby mode, `playtestUnlocked`, `activeFormatPref`, and room invite tokens) across **both 1-year `SameSite=Lax` cookies and `localStorage`** without requiring an account login.
  - `src/net/matchController.ts` & `src/net/useLocalBotController.ts` expose `BotLabBrain` (`'champion' | 'guideline' | 'hybrid' | 'baseline' | 'gen-${string}'`), `BOT_BRAIN_OPTIONS` (excluding legacy `heuristic`/`random` bots), `DEFAULT_BOT_BRAIN` (`'champion'`), `getResolvedBotLabInstance`, and full `botVsBot` AI-vs-AI playback controls (`p1BotBrain`, `p2BotBrain`, `botPaused`, `onToggleBotPause`, `onStepBot`, `botStepDelayMs`, `revealAllHands` via `projectStateForObserver`).
  - Both `npm.cmd run check` and `npm.cmd run typecheck:worker` pass cleanly.

## Priority Next Milestones & Known Items
1. **Live Playtest Bug Triage (Priority #1 through Dec 15+):**
   - Fast-turnaround fixes for any rules edge cases or online sync quirks discovered during live friend-vs-friend games (supports **Emergency Hotfix to `main` + `npm.cmd run deploy`** on command!).
2. **Engine & Rules Refinements (When Designer Approves):**
   - Confirm whether Zal `ZLR01` (L4 + Zal = 6-card starting hand) stays canonical or changes.
   - Implement engine hook changes for any future approved card reworks from Track 3 (e.g. `CN019` / `CN020` mini-rework if scheduled).
   - Audit any remaining subtle timing/priority (GA #15) or cross-faction edge cases surfaced by human play or Track 1 fuzzing.
3. **Online 1v1 Hardening & Structural Polish:**
   - Durable Object room TTL / alarm cleanup so abandoned rooms expire cleanly after inactivity.
   - Graceful reconnect UX polish (disconnect grace indicator, optional kick/reset stale lobby seat, deck-validation error details).
   - Optional match log export (JSON/text) for bug reports from online games!

## Sync & Safety Reminder
- Run both `npm.cmd run check` and `npm.cmd run typecheck:worker` before every commit.
- Never reference card IDs (`KG###`, `SR###`, etc.) in `src/engine/*.ts` (including comments).
- Stage only Track 2 files before committing.
