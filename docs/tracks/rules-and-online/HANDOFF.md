# Track 2 Handoff — Rules, Core Engine & Online 1v1 (`Remnants [2]`)

> **Read first:** `AGENTS.md`, `docs/tracks/README.md`, `docs/tracks/manager/HANDOFF.md` (for live peer Track IDs & Wave 1 Soft-Launch status), and `docs/CANON_RULINGS.md`.
> **Before editing Cloudflare Worker / DO files**, read `C:\Users\udons\.gemini\config\plugins\cloudflare\rules\workers.md` and the `workers-best-practices`, `durable-objects`, and `wrangler` skills.

## Scope & File Ownership
- **Write scope (exclusive):**
  - `src/engine/**` (core engine, `src/engine/cards/<faction>.ts`, `src/engine/projection.ts`, `src/engine/decks.ts`, all engine tests)
  - `worker/**` (`worker/index.ts`, `worker/MatchRoomDO.ts`, `worker/env.d.ts`)
  - `src/net/**` (`protocol.ts`, `roomEngine.ts`, `roomEngine.test.ts`, `playtestPreferences.ts`, `playtestPreferences.test.ts`, `matchController.ts`, `useLocalBotController.ts`, `useOnlineRoomController.ts`)
  - `wrangler.jsonc`, `tsconfig.worker.json`, `worker-configuration.d.ts`
  - `docs/CANON_RULINGS.md`, `docs/tracks/rules-and-online/HANDOFF.md`
- **Do NOT edit:** `src/sim/**`, `src/data/**`, `src/components/**`, `src/App.tsx`.

## Current Game, Engine & Server Baseline (`Dec 14, 2026` — Wave 1 Soft Launch)
- **Live Cloudflare Deployment (`https://remnants-tcg.udonster.workers.dev`):**
  - Deployed with `PLAYTEST_INVITE_SECRET` (`secret_text`) configured on Cloudflare Workers (`remnants-tcg`), `MatchRoomDO` (WebSocket Hibernation API + SQLite storage + rolling 24-hour inactivity TTL alarm cleanup), and `262/262` repo tests + `typecheck:worker` passing.
  - **Two-Ring Beta Enforcement:**
    1. **Public Soft Launch (`PUBLIC_BETA_FORMAT = 'wave1'`):** Unauthenticated `POST /api/rooms` creates `format: 'wave1', inviteOnly: false` rooms restricted server-side via `validateDeck(..., { format: 'wave1' })` to **`Kingdom`, `Sorcerers`, and `Arena`** (`90` cards; blocks off-wave `LR0` splashes and unreleased loyalties).
    2. **Invite-Only Extended Beta Vault (`format = 'full'`):** `POST /api/playtest/verify` and `POST /api/rooms` verify the host passcode in constant time (`SHA-256` + `timingSafeEqual` against `env.PLAYTEST_INVITE_SECRET`; auto-allowed on `localhost` dev) and mint a 48-hex-char per-room `inviteToken` (`?room=CODE&invite=TOKEN`, stripped from `RoomPublicState`, enforced on `JOIN` & `GET /api/rooms/:code`).
    3. **Multi-Game Playtest Flow & Dual Storage:** `RETURN_TO_LOBBY` (`onReturnToLobby`) returns a `FINISHED` room to `LOBBY` with both seats & decks preserved (`ready: false`) for instant deck swaps between games; `src/net/playtestPreferences.ts` persists settings & unlock state across both a 1-year `SameSite=Lax` cookie and `localStorage` without login.
- **Rules Engine (`src/engine/**`) & UX Controller Helpers (`src/net/**`):**
  - All 8/8 factions (`270` playable cards + `16` rules cards) scripted and verified against `docs/CANON_RULINGS.md` (`#1`–`#22`), **Balance Patch 1** (`MC013`, `MC006`, `MC020`, `KG001`, `SR015 Lockdown`, `SR013 Numb`, `GH019`, `RA022`/`RA011`, universal `ZL029 Subjugate` outside-field `+1` discard tax), **Balance Patch 2** (`MC004` `1` DMG; `ZL001`..`ZL030`; `hasFactionAccess` `TIER:` passive/auto matching), and **Balance Patch 3 — Sorcerers & Token Face Cleanup** (`SR007` `1MP` `0/3` inactive husk -> `X+1` piloted `2/2` at `1 MP` -> Drains back to `0/3` inactive husk; `SR009` `Drain 4`; `SR014` `1MP` + `(Hand) <= 4 HP` + `Drain 5`; `SR021` `2MP -/3`; `SR022` `1/3`; `SR023` `Drain 1`; `SR028` `Drain 2`; Clown `originalFace` off `mimicOriginalCard` + `getDisplayFaceInfo` `underlyingCard` & placeholder faces for Clown / Purity `1/1` & `2/2` / Barracks Recruit / Generator Spell).
  - Online `runSmartAutoPass` (`src/net/roomEngine.ts`) auto-passes empty `GS_USE` windows (`PASS_GS_USE` sole legal action with `holdPriority === false`), and `useLocalBotController.ts` exposes Solo + AI-vs-AI pause/speed controls with human-cadence adaptive step delays (`computeAdaptiveBotStepDelayMs`).
  - Strict slot partition (`0..rowCap-1` regular vs `>= rowCap` non-slot/overflow), single-pass `0-DUR` batch snapshotting (`CONTINUE_ZERO_DUR` `remainingCandidateIds`), `[convert in place] -> [put into hand]` MP conversion order, immediate orphaned MP destruction (`SRR02`), `SR007` dormant `0/3` slot-occupying inactive lifecycle + Step 5 overkill preservation, `GA #15` `(Auto)` comparator, and `src/engine/projection.ts` public-knowledge redaction (`GA #10`, all token backsides public) all verified.

## Priority Next Milestones
1. **Live 1v1 Playtest Rapid Bug Triage (Priority #1):** Surgical fixes + regression tests + `npm.cmd run deploy` for any rules edge cases or WebSocket/reconnect quirks surfaced during live human 1v1 playtesting.
2. **Online Quality-of-Life & Bug-Report Export:** Optional JSON/text match-log + action-replay export for 1-click bug reporting from online games, plus stale lobby seat kick/reset if needed.
3. **Future Coordination With Track 6 (Accounts / Auth — When Spun Up):** Cleanly bridge `playtestPreferences.ts` / `MatchRoomDO` seat identity with optional cloud accounts without breaking zero-login play.

## Sync & Safety Reminder
- Never reference card IDs (`KG###`..`ZL###`) in `src/engine/*.ts` (including comments), and never use `Math.random()` / `Date.now()` in `src/engine/`.
- Run both `npm.cmd run check` and `npm.cmd run typecheck:worker`, and stage only Track 2 files before committing.
