# Track 3 Handoff — Card Balance & Meta Lab (`Remnants [3]`)

> **Read first:** `AGENTS.md`, `docs/tracks/README.md`, `docs/CANON_RULINGS.md`, and `docs/AI_GUIDELINES.md`.

## Scope & File Ownership
- **Write scope (exclusive):**
  - `src/data/**` (`src/data/raw/seedTabs.json`, `src/data/raw/playtestDecks.json`, data importers)
  - `data/playtest-decks.csv` (re-import via `npm.cmd run import-decks`)
  - `docs/balance/**` (balance reports, patch proposals, meta matrix logs)
  - `docs/tracks/balance/HANDOFF.md`
- **Read-only tools:** `npm.cmd run sim -- --matrix ...`, `npm.cmd run sim -- --ab ...` (do NOT edit `src/sim/**` or `src/engine/**` directly!).
- **Handoff rule:** If a balance rework requires new or changed engine logic (e.g., reworking `SR015` Lockdown's mechanics), write a clear spec in `docs/balance/` and hand off the code implementation to **Track 2 (`Remnants [2]`)**.

## Critical Sequencing Rule (User Preference)
- **Rules first, Balance second:** Keep this track primarily in **analysis, telemetry, and proposal mode** while live rules testing (Track 2) and stronger AI training (Track 1) mature — and **NEVER push live card-stat mutations straight to `main` while Track 1 is mid-evolution!**
- Draft balance changes on a `track/balance-*` branch (or in `docs/balance/`), verify impact via headless sims, and merge to `main` only at an explicit user-approved **Balance Patch Sync** checkpoint.

## Current Baseline (Synced to `main` @ `cad4b64`)
- **Canonical card pool:** 270 playable cards + 16 Rules cards baked in `src/data/raw/seedTabs.json`; 12 competitive playtest decks (`data/playtest-decks.csv` → `src/data/raw/playtestDecks.json`) + 9 starter decks.
- **Known Balance Watchlist (from designer notes & early bot matrices):**
  - **`SR015` Lockdown:** Marked by the designer for a future rework (weak card + moving away from exact slot-number `#1 vs #3` targeting).
  - **Archetype / Deck Spread under Phase 1 Hybrid AI (660-game matrix):** Top performers included Kingdom Chronites (`85.5%`), Drone Spam (`77.1%`), Full Machines (`75.5%`), Even Kingdom (`73.6%`), Agro Arena Kingdom (`72.5%`), while `Hand Destruction Sorcs` frequently stalled to turn cap and `Gene Converter Heaven` / `Full Reanimators` were sensitive to AI play skill. **Always distinguish "AI doesn't know how to pilot this deck yet" from "deck/card is actually weak"!**
  - **`ZLR01` (Zal + L4 = 6-card start):** Flagged to double-check with designer after live playtesting with `Reanimator Magic Tricks`.

## Priority Next Milestones
1. **Baseline Telemetry Snapshot (`docs/balance/meta-baseline.md`):** Run a full 12-deck matrix using Track 1's strongest bot (`hybrid` / `champion`), capturing per-deck WR, first-player advantage, average game length, and top over/under-performing & stranded cards.
2. **Human vs. Bot Comparison:** Incorporate real playtest impressions from the user's friend-vs-friend matches so balance proposals reflect real human gameplay, not just 1-ply bot artifacts.
3. **Structured Patch Proposals:** Organize proposed tweaks into clean, reviewable patch tables (`Card ID`, `Current`, `Proposed`, `Goal`, `Needs Engine Change?`).
4. **Expand Playtest Deck Roster:** Add pure Zal, tri-faction, and new hybrid decks to `data/playtest-decks.csv` as the user designs them.

## Sync & Safety Reminder
- After editing `data/playtest-decks.csv`, always run `npm.cmd run import-decks` and `npm.cmd run check`.
- Stage only Track 3 files before committing.
