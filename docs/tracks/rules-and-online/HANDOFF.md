# Track 2 Handoff — Rules, Core Engine & Online 1v1 (`Remnants [2]`)

> **Read first:** `AGENTS.md`, `docs/tracks/README.md`, and `docs/CANON_RULINGS.md`.
> **Before editing Cloudflare Worker / DO files**, read `C:\Users\udons\.gemini\config\plugins\cloudflare\rules\workers.md` and the `workers-best-practices`, `durable-objects`, and `wrangler` skills.

## Scope & File Ownership
- **Write scope (exclusive):**
  - `src/engine/**` (core engine, `src/engine/cards/<faction>.ts`, `src/engine/projection.ts`, all engine tests)
  - `worker/**` (`worker/index.ts`, `worker/MatchRoomDO.ts`)
  - `src/net/**` (`protocol.ts`, `roomEngine.ts`, `roomEngine.test.ts`, `matchController.ts`, `useLocalBotController.ts`, `useOnlineRoomController.ts`)
  - `wrangler.jsonc`, `tsconfig.worker.json`, `worker-configuration.d.ts`
  - `docs/CANON_RULINGS.md`, `docs/tracks/rules-and-online/HANDOFF.md`
- **Do NOT edit:** `src/sim/**`, `src/data/**`, `src/components/**` (except coordinating tiny contract updates with Track 4 if `MatchController` changes).

## Current Baseline (Synced to `main`)
- **Rules Engine:**
  - All 8/8 factions (270 playable cards + 16 rules cards) scripted, tested (**234/234** repo tests passing), and guarded against card IDs in `src/engine/*.ts`.
  - All confirmed canon rulings + Dec 12 Written Rules & Engine Cross-Audit fixes implemented (`docs/CANON_RULINGS.md`, `src/engine/canonRulings.test.ts`, `src/engine/auditFixes.test.ts`): strict `(Re, Play)` flash-play check, 0-MP Sorcerers Absorb legality, full-row/Unique `destroyBoardCard` hook routing, non-destroy zone-change `onBeforeNonDestroyLeaveField` hook (with `[convert in place] -> [put into hand]` field-to-MP order and Absorb/in-place conversions excluded from leaving the field), immediate orphaned MP destruction (`SRR02`), `SR007` Immortal Construct dormant `0/2` unattached slot-occupying inactive lifecycle + Step 5 overkill preservation, temp-HP-first expiry, paid-by-default `heraldCard`, no-HP Front non-blocking combat rule, immediate Faction `(Use)` resolution (no Reply Window), post-mulligan Reanimators `[L2] GS (Auto)` discard + all-non-Reanimators `Living` + opponent-turn `OPT` `Living`, `"set"` existing-stat-only enforcement, `GA #15` `(Auto)` sorting, and 30+ faction card-script fixes (`GH010` `(Play): Unexhaust`, `SR011` field-card attach, `CN034` 0-DUR death, `KG010`/`KG011`/`KG022`/`KG023`, `ZL008`/`ZL011`/`ZL020`/`ZL026`/`ZL030`, etc.).
  - Strict board slot partition (`0..rowCap-1` regular slots vs `>= rowCap` non-slot & temporary overflow), unified banish-return (`returnBanishedEntryToBoard`), single-pass `0-DUR` batch snapshotting (`CONTINUE_ZERO_DUR` `remainingCandidateIds`, preventing `0-DUR <-> 0-DUR` Chronites re-flip loops and preserving queue priority ahead of `CONTINUE_END_PHASE` / `CONTINUE_PHASE_AUTOS`), `CONTINUE_PHASE_AUTOS` chaining, and `Experiment: Mirror` / Reanimate / free-play multi-Unique conflict prompts all verified.
  - `src/engine/projection.ts` enforces the canonical public-knowledge rule (flipped cardbacks, MP, and hand/board tokens stay public; unrevealed normal opponent hands, both decks, opponent prompts, `resolutionQueue`, `rngSeed`, and `history` are redacted).
- **Online 1v1 (LIVE on Cloudflare Workers!) & Local Bot Lab Controller:**
  - Deployed to Cloudflare (`remnants-tcg`, version `13a45348`) with `MatchRoomDO` (WebSocket Hibernation API + SQLite storage), server-side `validateDeck`, seat ownership enforcement, Undo/Sandbox lockouts, reconnect tokens, Smart Auto-Pass with per-seat `holdPriority`, Concede, 2-player Rematch, and Spectator projection.
  - `src/net/matchController.ts` & `src/net/useLocalBotController.ts` expose `BotLabBrain` (`'champion' | 'guideline' | 'hybrid' | 'baseline' | 'gen-${string}'`), `BOT_BRAIN_OPTIONS` (excluding legacy `heuristic`/`random` bots), `DEFAULT_BOT_BRAIN` (`'champion'`), `getResolvedBotLabInstance`, and full `botVsBot` AI-vs-AI playback controls (`p1BotBrain`, `p2BotBrain`, `botPaused`, `onToggleBotPause`, `onStepBot`, `botStepDelayMs`, `revealAllHands` via `projectStateForObserver`).
  - Both `npm.cmd run check` and `npm.cmd run typecheck:worker` pass cleanly.

## Priority Next Milestones & Known Items
1. **Live Playtest Bug Triage (Priority #1 through Dec 15+):**
   - Fast-turnaround fixes for any rules edge cases or online sync quirks discovered during live friend-vs-friend games (supports **Emergency Hotfix to `main` + `npm.cmd run deploy`** on command!).
2. **Engine & Rules Refinements (When Designer Approves):**
   - Confirm whether Zal `ZLR01` (L4 + Zal = 6-card starting hand) stays canonical or changes.
   - Implement engine hook changes for any approved card reworks from Track 3 (notably `SR015` Lockdown moving away from exact slot-number targeting).
   - Audit any remaining subtle timing/priority (GA #15) or cross-faction edge cases surfaced by human play or Track 1 fuzzing.
3. **Online 1v1 Hardening & Structural Polish:**
   - Durable Object room TTL / alarm cleanup so abandoned rooms expire cleanly after inactivity.
   - Graceful reconnect UX polish (disconnect grace indicator, optional kick/reset stale lobby seat, deck-validation error details).
   - Optional match log export (JSON/text) for bug reports from online games!

## Sync & Safety Reminder
- Run both `npm.cmd run check` and `npm.cmd run typecheck:worker` before every commit.
- Never reference card IDs (`KG###`, `SR###`, etc.) in `src/engine/*.ts` (including comments).
- Stage only Track 2 files before committing.
