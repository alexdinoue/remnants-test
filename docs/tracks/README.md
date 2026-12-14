# Remnants TCG — Track Ownership Map & Branching Protocol

This repository (`c:\Users\udons\Documents\GitHub\remnants-test`) is organized around **Track 0 (`Project Manager & Dispatcher`)** plus **5 dedicated specialist Tracks (`[1]`–`[5]`)** so each conversation stays lean, focused, and non-conflicting while sharing one canonical codebase.

---

## 1. Track 0 + The Five Specialist Tracks (Strict Disjoint File Ownership)

| Track | Conversation Title | Owned Paths (Write Scope) | Role & Handoffs |
|---|---|---|---|
| **Track 0** | `Remnants [0] - Project Manager & Dispatcher` | `docs/tracks/README.md`, `docs/tracks/manager/HANDOFF.md` (and `AGENTS.md` when approved) | User's primary front door: decomposes requests, sequences git commits, monitors Track bloat, runs Harvest → Archive → Respawn rotations (`track-manager` skill), and spins up new Tracks (e.g., future **Track 6: Accounts & Cloud Sync**). Never edits `src/` directly. |
| **Track 1** | `Remnants [1] - Bot Lab & AI Evolution` | `src/sim/**`, `scripts/sim.ts`, `scripts/train-bots.ts`, `data/ai/**`, `docs/AI_GUIDELINES.md`, `docs/tracks/bot-lab/HANDOFF.md` | Reads `src/engine/`, `src/data/` (never edits card stats/rules) |
| **Track 2** | `Remnants [2] - Rules, Core Engine & Online 1v1` | `src/engine/**`, `worker/**`, `src/net/**`, `wrangler.jsonc`, `tsconfig.worker.json`, `worker-configuration.d.ts`, `docs/CANON_RULINGS.md`, `docs/tracks/rules-and-online/HANDOFF.md` | Core rules engine, format gating (`RELEASE_FORMATS`), Cloudflare Worker + `MatchRoomDO` 1v1 multiplayer, and cookie/`localStorage` preferences |
| **Track 3** | `Remnants [3] - Card Balance & Meta Lab` | `src/data/**`, `data/playtest-decks.csv`, `docs/balance/**`, `docs/tracks/balance/HANDOFF.md` | Runs `npm.cmd run sim` read-only; curates the 89-deck (`26` Wave-1) catalog; hands off mechanic specs to Track 2 |
| **Track 4** | `Remnants [4] - Player UI, Readability & Polish` | `src/components/**`, `public/**`, `src/App.tsx`, `src/index.css`, `index.html`, `docs/tracks/ui-ux/HANDOFF.md` | Reads `src/engine/projection.ts`, `src/engine/decks.ts`, `src/net/matchController.ts`, `src/net/playtestPreferences.ts`, `src/sim/bots.ts` |
| **Track 5** | `Remnants [5] - Lore, Story Beats & Release Roadmap` | `docs/lore/**`, `docs/release/**`, `docs/tracks/lore-and-release/HANDOFF.md` | Canon Lore Bible, Wave 1–6 Story-Beat Roadmap, 100%-human Art/Audio Playbook, Extended Beta & Devlog Strategy |

> **Live Conversation IDs:** Always look up active peer `conversationId`s in [`docs/tracks/manager/HANDOFF.md`](file:///c:/Users/udons/Documents/GitHub/remnants-test/docs/tracks/manager/HANDOFF.md) (single source of roster truth across rotations).

### Shared Config Files (`AGENTS.md`, `package.json`, `vite.config.ts`, `tsconfig.json`)
- Treat shared root config files as **Track 0 / explicit-approval only**. Check `git --no-optional-locks status --short` before touching them, and never bundle unrelated edits.

---

## 2. Current Game Baseline: Wave 1 (3-Faction Beta) Soft Launch (`Dec 15, 2026`)

- **Live Production Deployment:** `https://remnants-tcg.udonster.workers.dev` (Cloudflare Workers Static Assets + SQLite `MatchRoomDO` Durable Objects + `PLAYTEST_INVITE_SECRET`).
- **Two-Ring Beta Model:**
  1. **Ring 1 — Public Soft Launch (`PUBLIC_BETA_FORMAT = 'wave1'`):** Visitors opening the public link play **`Wave 1: The Hub Reopens (Kingdom · Sorcerers · Arena)`** (`90` playable cards, `26` strictly `{KG, SR, AR}`-legal bundled decks, Wave-1 Lore Codex, offline `https://alexinoue.com/remnants/deck-builder/` importer saved to `My Decks`, dual Cookie + `localStorage` settings persistence without login, and open Wave-1 Online 1v1 rooms).
  2. **Ring 2 — Invite-Only Extended Beta Vault (`format = 'full'`):** All `8` factions (`270` playable cards + `16` rules cards + `89` zero-duplicate playtest decks) unlock via host passcode (`POST /api/playtest/verify`) or 1-click private friend room invite links (`?room=CODE&invite=TOKEN`), with post-game `RETURN_TO_LOBBY` deck swapping.

---

## 3. Keeping `main` Sane + Safe Parallel Work + Emergency Patches

1. **`main` Is Always Green & Deployable:**
   - Every commit on `main` must pass:
     ```powershell
     $env:PATH = "C:\Program Files\nodejs;$env:PATH"; npm.cmd run check; if ($LASTEXITCODE -eq 0) { npm.cmd run typecheck:worker }
     ```
   - Cloudflare production deploys (`npm.cmd run deploy`) always run from a clean, green `main`.
2. **Pre-Flight Check Before Every Edit:**
   - Run `git --no-optional-locks status --short` and `git --no-optional-locks branch --show-current` before modifying any file.
   - If another track has uncommitted edits in the working tree, **stop and coordinate via Track 0** rather than mixing commits or colliding on `.git/index.lock`.
   - Stage **only your track's owned files** (`git add <explicit paths>`) — **never** `git add -A` or `git add .`.
3. **Track Branches / Worktrees for Concurrent Edits:**
   - For multi-step work while another track edits concurrently, use an isolated `.worktrees/<slug>` git worktree or `track/<slug>` branch and merge cleanly back into `main` at verified checkpoints.
4. **Protecting Bot Lab from Mid-Run Balance Changes:**
   - **Track 3 (Balance)** MUST NEVER mutate `src/data/raw/seedTabs.json` or `data/playtest-decks.csv` directly on `main` while **Track 1 (Bot Lab)** is actively training/benchmarking a lineage. Draft balance proposals in `docs/balance/` or on a `track/balance-*` branch first, merge only at user-approved **Balance Patch Sync** checkpoints, and notify Track 1 to tag a fresh generation baseline.
5. **Emergency Hotfix to `main` (Live Playtesting):**
   - Apply the minimal surgical fix + regression test on clean `main`, pass `npm.cmd run check` + `npm.cmd run typecheck:worker`, commit, and run `npm.cmd run deploy` when requested.

---

## 4. Shared Project Guardrails (Inherited from `AGENTS.md`)

- **Zero card IDs** (`KG###`, `SR###`, `AR###`, `MC###`, `RA###`, `CN###`, `GH###`, `ZL###`) in `src/engine/*.ts` (including comments).
- **Zero `Math.random()` or `Date.now()`** in `src/engine/` or `src/sim/`. Preserve `state.fastSim`.
- **Zero `node:fs` / `node:path`** in `src/sim/**` or `src/net/**` (bundled into Vite browser & Cloudflare Workers).
- **No card art preview / lightbox** inside `InlineCardDrawer.tsx`.
- **Anti-Stall Protocol:** Mandatory `NotificationTimeoutSeconds` on every non-daemon `run_command`, never multiline `npx.cmd tsx -e "..."` in PowerShell 5.1, and mandatory `schedule` watchdog timers (`180–300s`) when waiting on subagents or peer tracks.
- **Keep `HANDOFF.md` crisp:** Update your track's `HANDOFF.md` at major milestones (replacing outdated historical noise rather than endlessly stacking old logs).
