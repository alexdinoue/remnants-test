# Track 2 Handoff — Rules, Core Engine & Online 1v1 (`Remnants [2]`)

> **Read first:** `AGENTS.md`, `docs/tracks/README.md`, `docs/tracks/manager/HANDOFF.md` (for live peer Track IDs & Wave 1 Soft-Launch status), and `docs/CANON_RULINGS.md`.
> **Before editing Cloudflare Worker / DO files**, read `C:\Users\udons\.gemini\config\plugins\cloudflare\rules\workers.md` and the `workers-best-practices`, `durable-objects`, and `wrangler` skills.

## Scope & File Ownership
- **Write scope (exclusive):**
  - `src/engine/**` (core engine, `src/engine/cards/<faction>.ts`, `src/engine/triggerQueue.ts`, `src/engine/projection.ts`, `src/engine/decks.ts`, all engine tests)
  - `worker/**` (`worker/index.ts`, `worker/MatchRoomDO.ts`, `worker/env.d.ts`)
  - `src/net/**` (`protocol.ts`, `roomEngine.ts`, `roomEngine.test.ts`, `playtestPreferences.ts`, `playtestPreferences.test.ts`, `matchController.ts`, `useLocalBotController.ts`, `useOnlineRoomController.ts`)
  - `wrangler.jsonc`, `tsconfig.worker.json`, `worker-configuration.d.ts`
  - `docs/CANON_RULINGS.md`, `docs/tracks/rules-and-online/HANDOFF.md`
- **Do NOT edit:** `src/sim/**`, `src/data/**`, `src/components/**`, `src/App.tsx`.

## Current Game, Engine & Server Baseline (`Dec 15, 2026` — Post-Playtest Rules & Host-Only Lobby Update)
- **First Live 1v1 Playtest Rules Update (`src/engine/**`, `docs/CANON_RULINGS.md` `#22`):**
  1. **Unified Card Play Lifecycle (`Reveal -> Replies -> Cost Paid -> Enters Field -> (Auto) Live -> (Play)`):**
     - All card plays onto the field (`PLAY_FROM_HAND`, `Age`, `Revert`, `Herald` to `FIELD`, `Reanimate`, Arena `Headline` of a Crowd Member, `KG001 (Hand): Pay 1`, `ZL005`) reveal onto `PlayCardStackItem` before paying play costs or entering the field.
     - Countered plays (`KG003`, `SR009`) go to Discard with **0 cost paid** and staged `KG007 Wealth` surviving; post-Reply unaffordable or slot-blocked plays return cleanly to their pre-play source zone (`Hand` / `Discard` / `Deck` / `Oblivion` / `Back` Crowd) with **0 cost paid** and `lastError: null`; Sorcerers attach-MP-on-play commits at `Cost Paid / Enters Field`; `SR015 Lockdown (Hand)` silences incoming stack plays (`effectsDisabledUntilStartOf`).
  2. **Non-Nesting FIFO `triggeredEffectQueue` + Nested Card Plays (`src/engine/triggerQueue.ts`, `GA #16`):**
     - While an outer card effect is active (`activeEffectDepth > 0`, active prompt, nested `replyChain`, or `isOuterContinuation` on `resolutionQueue`), `(Play)` and `"when X happens"` `(Auto)` reactions queue into `triggeredEffectQueue` and drain FIFO automatically after the outer effect finishes (`AR004 Tag Partner` full-Front temporary over-cap swap + Sideline; `CN025 Dimension Weaver` `removeFromGameAfterPlay`; `CN038` `1/1`; `CN057` exhausted; `CN051` Reverted silence).
  3. **Chronites `Age`/`Revert` Reply Windows & `[L2]+` `Herald` Past-vs-Future (`src/engine/chronites.ts`, `src/engine/cards/chronites.ts`):**
     - Both `Age` and `Revert` open Reply Windows across all phases including End-phase Step 31 `0-DUR` sweeps (`CN005` `suppressesReplyOnAge` suppresses Reply on `AGE` only).
     - At `[L2]+`, `CN025`, `CN038`, `CN057`, and `CN051` offer a `CHOOSE_OPTION` `Past` vs. `Future` picker whenever both faces are legal & affordable (auto-picking when only 1 face qualifies).
  4. **`(Pay)` Lock-In (`CANCEL_PAY`), Unified Cost Pickers (`CN`, `XC or XB`, Multi-Store `Power`), Pre-Commit `CANCEL_PROMPT`, & `EngineEvent` Source Attribution:**
     - `KG007 Wealth` / `KG029 Tax Collector` lock into matching plays (`activePayDiscount.lockedIn`) with `CANCEL_PAY` (`0 OPT` / no destroy) and destroy `Wealth` at `Card Cost paid`.
     - `PendingPrompt.canCancel` + `CANCEL_PROMPT` roll back pre-commit cost, Faction `(Use)`, and pre-Reply board/hand/discard/oblivion target/option prompts (redacted cleanly in `projection.ts`); `EngineEvent.sourceInstanceId` & `targetInstanceIds` attribute board triggers/effects for UI pulses.
- **Online 1v1 Host-Only Lobbies & Cloudflare Backend (`worker/**`, `src/net/**`):**
  - **Host-Only Lobby Control:** `RoomPublicState.hostSeat` (default `'P1'`), explicit `ClientToServerMessage` `{ type: 'START_MATCH' }` (`OnlineRoomController.startMatch`), and `FORBIDDEN_NOT_HOST` enforcement on `SET_FIRST_PLAYER`, `START_MATCH`, and `RETURN_TO_LOBBY` (`SET_READY` toggles seat readiness without auto-starting).
  - **Two-Ring Beta & DO Hibernation:** Public `wave1` (`Kingdom`, `Sorcerers`, `Arena`) vs. passcode-verified `full` rooms (`48`-hex `inviteToken`), `MatchRoomDO` SQLite + 24h TTL cleanup, `CANCEL_PAY` & `CANCEL_PROMPT` whitelisted in `ALLOWED_ONLINE_ACTION_TYPES`, and smart `GS_USE`/Reply auto-pass.

## Priority Next Milestones
1. **Merge & Live Playtest Follow-Up:** Coordinate with Track 0 to merge `track/playtest-engine-net` alongside Track 4 UI updates and deploy to Cloudflare Workers when approved.
2. **Online Quality-of-Life & Bug-Report Export:** Optional 1-click JSON/action-replay export from online matches and optional host stale-seat kick/reset in `LOBBY`.
3. **Future Coordination With Track 6 (Accounts / Auth — When Spun Up):** Bridge `playtestPreferences.ts` / `MatchRoomDO` seat identity with optional cloud accounts without breaking zero-login play.

## Sync & Safety Reminder
- Never reference card IDs (`KG###`..`ZL###`) in `src/engine/*.ts` (including comments), and never use `Math.random()` / `Date.now()` in `src/engine/`.
- Run both `npm.cmd run check` and `npm.cmd run typecheck:worker`, and stage only Track 2 files before committing.
