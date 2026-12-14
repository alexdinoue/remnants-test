# Track 0 Handoff — Project Manager & Dispatcher (`Remnants [0]`)

> **Read first:** `AGENTS.md`, `docs/tracks/README.md`, and the global `track-manager` skill (`C:\Users\udons\.gemini\config\skills\track-manager\SKILL.md`).

---

## Executive Snapshot (For User & Future Cross-Project `Studio [0]`)

- **Project:** *Remnants TCG* (`c:\Users\udons\Documents\GitHub\remnants-test`, Antigravity `projectId`: `c2d0f680-0e52-40ad-b33a-b1e7a19b3319`)
- **Current Phase:** **Wave 1 (3-Faction Loose Beta: `Kingdom · Sorcerers · Arena`) Soft Launch + Live Friend 1v1 Playtesting** (`Phase 1: Extended DIY Beta`)
- **Live Server:** `https://remnants-tcg.udonster.workers.dev` (Cloudflare Workers + `MatchRoomDO` SQLite Durable Objects + `PLAYTEST_INVITE_SECRET` configured; `262/262` repo tests + `typecheck:worker` green)
- **What Just Shipped (`Dec 14, 2026`):**
  1. **Two-Ring Beta:** Public visitors default to `Wave 1: The Hub Reopens (Kingdom · Sorcerers · Arena)` (`90` playable cards, `19` strictly Wave-1-legal bundled decks, Wave-1 Lore Codex, public Wave-1 1v1 rooms). Host passcode (`PLAYTEST_INVITE_SECRET`) unlocks `Balance Lab: Full Set 1 (All 8 Factions)` (`270` playable cards, `82` zero-duplicate playtest decks) and creates private `?room=CODE&invite=TOKEN` rooms that auto-unlock all 8 factions for invited friends.
  2. **Offline Deckbuilder Import & Local Save:** Inline `https://alexinoue.com/remnants/deck-builder/` importer across Solo & Online lobbies (saving to `My Decks` + bare `ZL003` Void URL support), post-game `RETURN_TO_LOBBY` deck swapping without leaving the room, and dual 1-year `SameSite=Lax` Cookie + `localStorage` preferences persistence without login.
  3. **All 8 Factions + Deck-Based Gameplans AI (`Champion gen-043` + `Gen-050..051`):** Complete 270-card rules engine (Balance Patches 1 & 2 applied) + `gameplan.ts` Skills 1–5 (`92.2%` vs legacy heuristic across `Core-16`).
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
| **Track 1** | `Remnants [1] - Bot Lab & AI Evolution` | `1a8ae1b9-ebff-46c4-b2c9-8c43c2fd95e2` | `src/sim/**`, `scripts/sim.ts`, `scripts/train-bots.ts`, `data/ai/**`, `docs/AI_GUIDELINES.md`, `docs/tracks/bot-lab/HANDOFF.md` | `docs/tracks/bot-lab/HANDOFF.md` | `2026-12-15` |
| **Track 2** | `Remnants [2] - Rules, Core Engine & Online 1v1` | `579a9174-3118-432b-9961-29ab33cc84ab` | `src/engine/**`, `worker/**`, `src/net/**`, `wrangler.jsonc`, `tsconfig.worker.json`, `worker-configuration.d.ts`, `docs/CANON_RULINGS.md`, `docs/tracks/rules-and-online/HANDOFF.md` | `docs/tracks/rules-and-online/HANDOFF.md` | `2026-12-14` |
| **Track 3** | `Remnants [3] - Card Balance & Meta Lab` | `80989f4e-1161-48bb-a8f2-b1c55b02ac55` | `src/data/**`, `data/playtest-decks.csv`, `docs/balance/**`, `docs/tracks/balance/HANDOFF.md` | `docs/tracks/balance/HANDOFF.md` | `2026-12-14` |
| **Track 4** | `Remnants [4] - Player UI, Readability & Polish` | `686addab-71b9-4e6f-bd05-21b8ca67be65` | `src/components/**`, `public/**`, `src/App.tsx`, `src/index.css`, `index.html`, `docs/tracks/ui-ux/HANDOFF.md` | `docs/tracks/ui-ux/HANDOFF.md` | `2026-12-14` |
| **Track 5** | `Remnants [5] - Lore, Story Beats & Release Roadmap` | `fda340f8-8125-41b7-9a50-6158674d2ae9` | `docs/lore/**`, `docs/release/**`, `docs/tracks/lore-and-release/HANDOFF.md` | `docs/tracks/lore-and-release/HANDOFF.md` | `2026-12-14` |

### Archived Pre-Soft-Launch Conversations (`Dec 14, 2026` Cleanse)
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
