# Track 0 Handoff — Project Manager & Dispatcher (`Remnants [0]`)

> **Read first:** `AGENTS.md`, `docs/tracks/README.md`, and the global `track-manager` skill (`C:\Users\udons\.gemini\config\skills\track-manager\SKILL.md`).

---

## Executive Snapshot (For User & Future Cross-Project `Studio [0]`)

- **Project:** *Remnants TCG* (`c:\Users\udons\Documents\GitHub\remnants-test`, Antigravity `projectId`: `c2d0f680-0e52-40ad-b33a-b1e7a19b3319`)
- **Current Phase:** **Wave 1 (3-Faction Loose Beta: `Kingdom · Sorcerers · Arena`) Soft Launch + Live Friend 1v1 Playtesting** (`Phase 1: Extended DIY Beta`)
- **Live Server:** `https://remnants-tcg.udonster.workers.dev` (Cloudflare Workers + `MatchRoomDO` SQLite Durable Objects + `PLAYTEST_INVITE_SECRET` configured; `293/293` repo tests + `typecheck:worker` green locally on `main`, ready to `git push` + `npm.cmd run deploy` when requested)
- **What Just Shipped Locally (`Dec 15, 2026` — Live 1v1 Playtest #1 Rules, UI/UX, Host Lobby & Bot Sync):**
  1. **New Card Play Window & Non-Nesting FIFO Trigger Queue (`30e750a`, `979a826`):** Unified all field card plays (`PLAY_FROM_HAND`, `Age`, `Revert`, `Herald` to `FIELD`, `Reanimate`, Arena `Headline` of Crowd Member, `KG001 (Hand)`, `ZL005`) onto **`Reveal -> Replies -> Card Cost paid -> Enters field -> (Auto) live -> (Play) triggers in order`** (countered = Discard + `0` cost paid + staged `Wealth` survives; resource-denied in Reply = returns to pre-play zone + `0` cost paid). Added `src/engine/triggerQueue.ts` so nested card plays run up through `Enters field` (`(Auto)` live) while all `(Play)` & triggered `"when X happens"` reaction effects queue FIFO until the outer effect finishes (`AR004 Tag Partner`, `CN025 Dimension Weaver` & `CN024 Planar Wraith` errata, `CN038`, `CN057`, `CN051`).
  2. **Interactive `CN` / Store `Power` Cost Pickers, `Pay` Lock-In, `[L2]+ Herald` Past/Future, `Age`/`Revert` Replies, Universal Cancels & Host-Only Lobbies (`30e750a`):** Added `[L4]` set-aside vs hand `CN` picker, multi-Store `Power` picker, `KG007 Wealth` / `KG029 Tax Collector` `Pay` lock-in + `CANCEL_PAY` (destroying `Wealth` only when Cost is paid), `[L2]+` `Herald` Past-vs-Future picker (`CN025`, `CN038`, `CN057`, `CN051`), Reply Windows on both `Age` and `Revert` across all phases (including End-phase `0-DUR`), universal pre-commit `CANCEL_PROMPT`, and Host-only `hostSeat` (`SET_FIRST_PLAYER`, explicit `START_MATCH`, `RETURN_TO_LOBBY`).
  3. **All 14 Playtest UI/UX Upgrades (`1becce5`, `29074b2`):** Read-only Opponent Faction Effects panel, dynamic `L0` badges for both seats, distinct Amber `SPD` vs Sky-Cyan `DUR` across all tiles/drawers/`RemnantsCard`, Chronites `Past ↔ Future` dual-face inspection everywhere, single hover tooltip fix, clickable `Removed` (`removedFromGame`) + `CN Set-Aside` + `Oblivion` in Zones, `z-[25]` combat/trigger arrows above middle boxes, persisted `Cards: Compact | Full` board toggle, lifted `useOnlineRoomController` in `App.tsx` (zero-disconnect Deck Builder/Codex), pulsing `EngineEvent.sourceInstanceId` trigger spotlight + tether, 100%-coverage bold `<FormattedEffectText />` across all 286 cards & dark-UI drawers, `L0` unnumbered faction sorting icons, and 2-up `<RemnantsCard />` Herald Past/Future prompt UI.
  4. **Bot Lab Sync (`2c07083`):** Updated `src/sim/` for pre-cost Reply enabler denial, `Pay` lock-in / `CANCEL_PAY` / `CANCEL_PROMPT` anti-loop safeguards, smart `CN` / Store `Power` cost ordering, `[L2]+ Herald` face scoring, and `maxStackSteps`/`maxPromptSteps` horizon bumps (verified across 64-game 8-faction mirror & cross-faction `fastSim` gauntlets with `0` errors).
- **Top Upcoming Priorities:**
  1. **Live 1v1 Playtest Triage:** Route any rules, sync, or UX friction surfaced during Alex's live 1v1 games to Track 2 (engine/online) and Track 4 (UI/UX) for rapid hotfixes + `npm.cmd run deploy`.
  2. **UI/UX Readability & Social Links (`Track 4` + `Track 5`):** Turn-alert audio/visual polish, laptop-resolution board readability, and dropping live Discord / Ko-fi / Patreon / YouTube URLs into `src/components/releaseConfig.ts` when ready.
  3. **Future New Track Candidate (`Track 6 — Accounts, Auth & Cloud Sync`):** Spin up a dedicated Track 6 (e.g., Cloudflare D1 + lightweight auth/OAuth) when Alex is ready to add optional player accounts, cloud deck sync, and cosmetics on top of local cookie/`localStorage` profiles.

---

## Active Track Roster (Single Source of Roster Truth)

> Updated on every Track rotation or new Track creation by Track 0 (`track-manager` skill).

| Track | Title | Active `conversationId` | Owned Write Scope | Handoff Doc | Last Rotated |
|---|---|---|---|---|---|
| **Track 0** | `Remnants [0] - Project Manager & Dispatcher` | `fa2d721c-47bc-489b-9e49-c6b7b413de66` | `docs/tracks/README.md`, `docs/tracks/manager/HANDOFF.md` | `docs/tracks/manager/HANDOFF.md` | `2026-12-14` |
| **Track 1** | `Remnants [1] - Bot Lab & AI Evolution` | `c0a0a5a3-d579-459d-aac9-a121047d4367` | `src/sim/**`, `scripts/sim.ts`, `scripts/train-bots.ts`, `data/ai/**`, `docs/AI_GUIDELINES.md`, `docs/tracks/bot-lab/HANDOFF.md` | `docs/tracks/bot-lab/HANDOFF.md` | `2026-12-15` |
| **Track 2** | `Remnants [2] - Rules, Core Engine & Online 1v1` | `f4ffa889-0418-47ce-be92-e8988b13222c` | `src/engine/**`, `worker/**`, `src/net/**`, `wrangler.jsonc`, `tsconfig.worker.json`, `worker-configuration.d.ts`, `docs/CANON_RULINGS.md`, `docs/tracks/rules-and-online/HANDOFF.md` | `docs/tracks/rules-and-online/HANDOFF.md` | `2026-12-15` |
| **Track 3** | `Remnants [3] - Card Balance & Meta Lab` | `a77ddeda-90c5-4abd-b121-7e2c539e9df6` | `src/data/**`, `data/playtest-decks.csv`, `docs/balance/**`, `docs/tracks/balance/HANDOFF.md` | `docs/tracks/balance/HANDOFF.md` | `2026-12-15` |
| **Track 4** | `Remnants [4] - Player UI, Readability & Polish` | `4aa02609-b972-4805-9854-7fcf9c4cbe64` | `src/components/**`, `public/**`, `src/App.tsx`, `src/index.css`, `index.html`, `docs/tracks/ui-ux/HANDOFF.md` | `docs/tracks/ui-ux/HANDOFF.md` | `2026-12-15` |
| **Track 5** | `Remnants [5] - Lore, Story Beats & Release Roadmap` | `fda340f8-8125-41b7-9a50-6158674d2ae9` | `docs/lore/**`, `docs/release/**`, `docs/tracks/lore-and-release/HANDOFF.md` | `docs/tracks/lore-and-release/HANDOFF.md` | `2026-12-14` |

### Archived Conversations (`Dec 14–15, 2026` Rotations)
- `c3526663-643c-48ee-89f8-1ca6d61611d6` — Live Playtest #1 Bot Sync `Remnants [1]` (archived after `2c07083` merge)
- `0a0754f5-ed10-4e75-a5f0-4d0b3b67f7d2` — Live Playtest #1 Play-Window, FIFO Queue & Host Lobby `Remnants [2]` (archived after `30e750a` merge)
- `12795bf3-b69f-45c0-ad80-7c5320b2045e` — Live Playtest #1 14-Item UI/UX & Seam Polish `Remnants [4]` (archived after `29074b2` merge)
- `1a8ae1b9-ebff-46c4-b2c9-8c43c2fd95e2` — 30-Card Arena Mastery Iteration 3.5 `Remnants [1]` (archived after `23c7c59`)
- `579a9174-3118-432b-9961-29ab33cc84ab` — Sorcerers/Token/UX-Helpers `Remnants [2]` (archived after `ec7a1e3`)
- `80989f4e-1161-48bb-a8f2-b1c55b02ac55` — Wave-1 & 30-Card Arena Dossier `Remnants [3]` (archived after `a2b9461`)
- `686addab-71b9-4e6f-bd05-21b8ca67be65` — Token & Tier 1+2 Gameplay UX Waves A+B `Remnants [4]` (archived after `a351668`)
- `7de2e3b1-3916-4c35-91fe-5ebcf475c4c2` — Pre-soft-launch `Remnants [1]` (archived)
- `361a096d-8a4e-40b5-a8fd-2624b9f71287` — Wave-1 Arena/Sorcerers Pass-1 `Remnants [1]` (archived after `f4aa082` merge)
- `47cea533-19e2-4035-8f23-ad9b0797da54` — 30-Card Arena Mastery Iterations 1 & 2 `Remnants [1]` (archived after `77889aa`)
- `89350dd1-e3a7-417a-ba02-ca0335713146` — Pre-soft-launch `Remnants [2]` (archived)
- `874f2540-0ea7-47b2-a826-8adb2671602d` — Pre-soft-launch `Remnants [3]` (archived)
- `bbef16da-3603-411c-a0b5-3be47e2fcf08` — Pre-soft-launch `Remnants [4]` (archived)
- `369e2005-a486-4d46-b302-f7945948a6d3` — Pre-soft-launch `Remnants [5]` (archived)
- `137740e2-96bb-4356-a5fc-92a1d971b247` — Early `/teamwork` `Remnants - Factions & Balance Coordinator` (archived)

---

## Track 0 Operating Checklist

1. **Stay Hands-Off `src/`:** Decompose user requests into clear, file-scoped briefs and dispatch them to Tracks `[1..5]` via `send_message` + a `schedule` watchdog timer (`180–300s`).
2. **Coordinate Git Commits Cleanly:** Always check `git --no-optional-locks status --short` before dispatching edits; sequence `main` commits or require `.worktrees/<slug>` for parallel edits so `.git/index.lock` never collides.
3. **Proactive Context Gardening:** Periodically run the `Get-TrackHealth` check from the `track-manager` skill; suggest `/compact` at light checkpoints or execute **Harvest → Archive → Respawn** (`model: "gemini-4-carbon-high"`) whenever a Track grows heavy or shifts milestones.
