# Track 0 Handoff — Project Manager & Dispatcher (`Remnants [0]`)

> **Read first:** `AGENTS.md`, `docs/tracks/README.md`, and the global `track-manager` skill (`C:\Users\udons\.gemini\config\skills\track-manager\SKILL.md`).

---

## Executive Snapshot (For User & Future Cross-Project `Studio [0]`)

- **Project:** *Remnants TCG* (`c:\Users\udons\Documents\GitHub\remnants-test`, Antigravity `projectId`: `c2d0f680-0e52-40ad-b33a-b1e7a19b3319`)
- **Current Phase:** **Wave 1 (3-Faction Loose Beta: `Kingdom · Sorcerers · Arena`) Soft Launch + Live Friend 1v1 Playtesting** (`Phase 1: Extended DIY Beta`)
- **Live Server:** `https://remnants-tcg.udonster.workers.dev` (Cloudflare Workers + `MatchRoomDO` SQLite Durable Objects + `PLAYTEST_INVITE_SECRET` configured; `279/279` repo tests + `typecheck:worker` green locally, ready to `npm.cmd run deploy` when requested)
- **What Just Shipped (`Dec 15, 2026` — Wave-1 Sorcerers Patch, 30-Card Arena Mastery & Gameplay UX Waves A+B):**
  1. **Sorcerers 7-Card Patch (`ec7a1e3`):** Shipped Alex's exact Sorcerers tweaks (`SR007 Immortal Construct` `1MP` `0/3` husk lifecycle verified, `SR009 Dispel` `Drain 4`, `SR014 Implode` `1MP` `<=4 HP` `Drain 5`, `SR021 Repeater` `2MP -/3`, `SR022 Reckless Caster` `1/3`, `SR023 Reforger` `Drain 1`, `SR028 Reconstitute` `E Drain 2`; `SR003` untouched).
  2. **3.5-Iteration 30-Card Arena Bot Mastery & `89`-Deck (`26` Wave-1) Catalog (`f4aa082`, `23c7c59`, `a2b9461`):** Overhauled Arena tactical play across all `30` Arena cards (`0` Arena card buffs needed!) and expanded bundled decks `82 → 89` (`19 → 26` Wave-1 legal, `30/30` Arena cards bundled; `#3 Arena Ramp` `17.1% → 45.0%`, `#26 Mono-AR4 Double-Dino` `53.0%`, `#85/#86 AR4+LR0` `61.0%/63.0%`, `#87/#88 AR3 Hybrids` `81.0%/71.0%` with `#88` beating `#17 Even Kingdom` `3–1`; full `1,300`-game report in `docs/balance/WAVE1_AND_ARENA_30CARD_MASTERY_DEC15.md`).
  3. **Token Faces, Zero-Jump Bot Dock, Per-Phase Reply Locks & Tier 1+2 In-Match Gameplay UX (`a351668`):** Fixed `Clown` (`TOKEN_CLOWN.svg`, never `"Mimic"`) & Zal un-faced tokens (`TOKEN_ZAL.svg`), public "Other Side" dual hover + zero-art `<TokenOtherSideDetails />` inspector, locked-width `0px`-jump Bot-vs-Bot/Solo `Pause` & `Speed` dock + adaptive bot pacing, Online Turn-0 `GS_USE` auto-pass, `S·D·G·C·R·E` Phase Reply Window Locks, direct 1-click board/hand prompt targeting, floating delta/hit/ghost feedback, WebAudio + tab-title turn alerts, SVG combat/stack/Shelter arrows, HTML5 Drag-and-Drop, and Smart Turn / Batch Crowd controls.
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
| **Track 1** | `Remnants [1] - Bot Lab & AI Evolution` | `c3526663-643c-48ee-89f8-1ca6d61611d6` | `src/sim/**`, `scripts/sim.ts`, `scripts/train-bots.ts`, `data/ai/**`, `docs/AI_GUIDELINES.md`, `docs/tracks/bot-lab/HANDOFF.md` | `docs/tracks/bot-lab/HANDOFF.md` | `2026-12-15` |
| **Track 2** | `Remnants [2] - Rules, Core Engine & Online 1v1` | `0a0754f5-ed10-4e75-a5f0-4d0b3b67f7d2` | `src/engine/**`, `worker/**`, `src/net/**`, `wrangler.jsonc`, `tsconfig.worker.json`, `worker-configuration.d.ts`, `docs/CANON_RULINGS.md`, `docs/tracks/rules-and-online/HANDOFF.md` | `docs/tracks/rules-and-online/HANDOFF.md` | `2026-12-15` |
| **Track 3** | `Remnants [3] - Card Balance & Meta Lab` | `a77ddeda-90c5-4abd-b121-7e2c539e9df6` | `src/data/**`, `data/playtest-decks.csv`, `docs/balance/**`, `docs/tracks/balance/HANDOFF.md` | `docs/tracks/balance/HANDOFF.md` | `2026-12-15` |
| **Track 4** | `Remnants [4] - Player UI, Readability & Polish` | `12795bf3-b69f-45c0-ad80-7c5320b2045e` | `src/components/**`, `public/**`, `src/App.tsx`, `src/index.css`, `index.html`, `docs/tracks/ui-ux/HANDOFF.md` | `docs/tracks/ui-ux/HANDOFF.md` | `2026-12-15` |
| **Track 5** | `Remnants [5] - Lore, Story Beats & Release Roadmap` | `fda340f8-8125-41b7-9a50-6158674d2ae9` | `docs/lore/**`, `docs/release/**`, `docs/tracks/lore-and-release/HANDOFF.md` | `docs/tracks/lore-and-release/HANDOFF.md` | `2026-12-14` |

### Archived Conversations (`Dec 14–15, 2026` Rotations)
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
