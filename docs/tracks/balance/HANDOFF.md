# Track 3 Handoff — Card Balance & Meta Lab (`Remnants [3]`)

> **Read first:** `AGENTS.md`, `docs/tracks/README.md`, `docs/tracks/manager/HANDOFF.md` (for live peer Track IDs & Wave 1 Soft-Launch status), `docs/CANON_RULINGS.md`, and `docs/AI_GUIDELINES.md`.

## Scope & File Ownership
- **Write scope (exclusive):**
  - `src/data/**` (`src/data/raw/seedTabs.json`, `src/data/raw/playtestDecks.json`, `src/data/playtestDecks.ts`, `src/data/csvParser.test.ts`, data parsers/importers)
  - `data/playtest-decks.csv` (always re-import via `npm.cmd run import-decks` after editing! **`How to Play` is strictly player-facing strategy prose — NEVER put win rates, tier labels, turn averages, or dev/patch notes in `playtest-decks.csv`!**)
  - `docs/balance/**` (living win-rate & matchup source of truth: **`docs/balance/VERIFIED_META_STATE.md`**, plus historical patch/benchmark reports)
  - `docs/tracks/balance/HANDOFF.md`
- **Read-only tools:** `npm.cmd run sim -- --matrix ...`, `npm.cmd run sim -- --ab ...` (never edit `src/sim/**`, `src/engine/**`, or `src/components/**`).
- **Handoff rule:** If a proposed card rework requires new or changed engine hooks, write a crisp spec in `docs/balance/` and route implementation to **Track 2** via **Track 0 (`Remnants [0]`)**.

## Critical Sequencing Rule
- **Never mutate `src/data/raw/seedTabs.json` or `data/playtest-decks.csv` directly on `main` while Track 1 is mid-training or another track has uncommitted work.** Draft balance proposals in `docs/balance/` or on a `track/balance-*` branch and merge only at user-approved **Balance Patch Sync** checkpoints coordinated through Track 0.

## Current Game & Balance Baseline (`Dec 15, 2026` — Wave-1 Sorcerers Patch & 30-Card Arena Mastery)
- **Live Two-Ring Soft Launch:**
  1. **Ring 1 — Public Wave 1 Beta (`PUBLIC_BETA_FORMAT = 'wave1'`, `Kingdom · Sorcerers · Arena`):** `90` playable cards (`30 KG + 30 SR + 30 AR`). **`26 / 89`** bundled playtest decks are **100% strictly Wave-1 legal** (zero Zal, zero off-wave cards), covering all 3 pure `L4`s (`3 Pure KG L4`, `6 Pure SR L4`, `5 Pure Mono-AR4`, `3 Pure AR4 + Wave-1 LR0 splashes`) and all 3 Wave-1 hybrid pairs (`3 KG/SR`, `3 KG/AR`, `3 SR/AR` across `L2/L2` & `L3/L1`). Across the `1,300`-game `26`-deck symmetric Wave-1 matrix (`median=8, mean=9.25` turns, `0.6%` draw rate, `55.1%/44.3%` P1/P2), all 3 factions field multiple `>50%` contenders (`#17 Even KG` `85.0%`, `#18 Noble KG` `82.0%`, `#87 AR3/KG1 Palisade` `81.0%`, `#88 AR3/SR1 Tempo-Burn` `71.0%` [`3-1` vs `#17`!], `#9 Agro Arena KG` `70.0%`, `#39 SR2/AR2` `64.0%`, `#86 AR4+LR0 Control` `63.0%`, `#85 AR4+LR0 Vanguard` `61.0%`, `#26 Mono-AR4 Double-Dino` `53.0%`, `#21 Construct SR4` `51.0%`, `#24 Reforger SR4` `50.0%`, `#2 15-Spell SR4` `49.0%`).
  2. **Ring 2 — Invite-Only Extended Beta Vault (`format = 'full'`):** All `270` playable cards + `16` Rules cards + **`89` zero-duplicate curated 40-card playtest decks** (`data/playtest-decks.csv` → `src/data/raw/playtestDecks.json`), covering **`Core-16` (`#1`–`#16`)**, **`21/21` (`100%`) non-Zal dual-faction pairs**, **`30/30` (`100%`) Arena cards (`AR001`–`AR030`)**, Zal Core / `+Zal` (including `#89 Arena L4 + Zal` at `50.0%` vs `Core-16`), `ZL003` Void/Purity, and Wacky/Rogue lists. Legacy `starter-*` decks are retired from UI/balance workflows.
- **Shipped Patches & Reference Reports (`docs/balance/`):**
  - **Balance Patch 1 (`BALANCE_PATCH_1_DEC13.md`):** Shipped 12 updates (`MC013`, `MC006`, `MC020`, `MC002`, `KG001`, `SR015 Lockdown` rework, `SR013 Numb`, `GH019`, `RA022`, `RA020`, universal `ZL029 Subjugate` outside-field tax) + single-pass `0-DUR` batch fix (`CN019`/`CN020`).
  - **Balance Patch 2 (`BALANCE_PATCH_2_ZAL_DEC14.md` & `ZAL_OVERNIGHT_EVOLUTION_DEC14.md`):** Shipped `MC004 Drone Cannon` (`2 → 1` DMG) + 12 Zal reworks (`ZL001`–`ZL003`, `ZL005 + CNR01 [L2]`, `ZL016`, `ZL017`, `ZL019`, `ZL023`, `ZL024`, `ZL026`, `ZL027`, `ZL028`, `ZL030`).
  - **6,472-Game `Core-16`, `Wave-1` & `Deck-Based Gameplans` Benchmark (`CORE16_WAVE1_AND_GAMEPLAN_REPORT_DEC14.md`):** Symmetric turn clock (`median=7, mean=9.1`) and `92.2%` `champion` win rate over legacy heuristic.
  - **Wave-1 Sorcerers 7-Card Patch (`ec7a1e3`) & 30-Card Arena Mastery Report (`WAVE1_AND_ARENA_30CARD_MASTERY_DEC15.md`):** Shipped Alex's 7 Sorcerers buffs (`SR007`, `SR009`, `SR014`, `SR021`, `SR022`, `SR023`, `SR028`) + `#3 Arena Ramp` `AR030:2` legality fix; validated Track 1's `23c7c59` Arena Bot Mastery + `Scopes A–E` Arena deck optimization (`0` Arena card buffs needed; `#3 Arena Ramp` `17.1% → 45.0%`, `#26 Mono-AR4` `21.1% → 53.0%`, `#86/#85 AR4+LR0` `63.0%/61.0%`, `#87/#88 AR3 Hybrids` `81.0%/71.0%`).
  - **Live 1v1 Playtest Non-Nesting Wording Errata (`Dec 15, 2026`):** Updated `CN025 Dimension Weaver` (`; it then leaves the game after resolving any (Play) effects`) and sibling `CN024 Planar Wraith` (`; it then leaves the game after its (Play) effect and ensuing battle end, and its controller takes 1 damage`) in `src/data/raw/seedTabs.json` to align card text with the confirmed non-nesting effect resolution rule (`GA #16`); kept `KG005 Mudslide` and `CNR01` `[L2]` Herald Past/Future gating canonical and untouched.
  - **Living Meta State & Player-Facing Deck Guides (`Dec 15, 2026` — `VERIFIED_META_STATE.md`):** Consolidated all verified Wave-1 (`26`-deck) and Full-Set (`89`-deck / `Core-16` / `Core-15` / `Top-8`) win rates, turn clocks, and matchup splits into **`docs/balance/VERIFIED_META_STATE.md`**, rewrote all `89` `How to Play` guides in `data/playtest-decks.csv` → `src/data/raw/playtestDecks.json` as purely player-facing 1–2 sentence strategy tips, and updated `src/data/playtestDecks.ts` so `deck.description` omits the `"No Zal — "` prefix.
- **Locked Designer Balance Pillars (Never Violate):**
  - **Target Game Clock:** `4–5` turns baseline for proactive tabletop aggro/tempo; `7–10` turns for digital midrange/ramp/control; prevent Turn-20+ non-interactive prison stalls from dominating.
  - **`GHR01` Lore/Rules Pillar:** Gene Hunters **intentionally have NO `[L2]` and NO `[L4]` Faction Rules** (cross-faction assimilators; `LR4` cards exist for dedicated GH builds). Never propose adding `[L2]` or `[L4]` rules to `GHR01`.
  - **`ZLR01` (L4 + Zal = 6-card opening hand):** Validated across A/B matrices and kept canonical.
  - **Staged Wave Order (`RELEASE_PLAN_DRAFT.md`):** Wave 1 (`KG · SR · AR`) → Wave 2 (`+ Machines`) → Wave 3 (`+ Reanimators`) → Wave 4 (`+ Gene Hunters`) → Wave 5 (`+ Chronites`) → Wave 6 (`+ Zal`) → Set 2 (`"Alliance"` Dual-Faction cards).

## Priority Next Milestones
1. **Human Live 1v1 Playtest Synthesis:** Weigh real impressions from Alex + playtester friend 1v1 sessions (and early Wave-1 public beta games) ahead of pure 2-ply bot horizon artifacts — especially on the 4 optional watchlist items in `WAVE1_AND_ARENA_30CARD_MASTERY_DEC15.md` (`Pure KG L4` vs human `SR L4` pilots, `ARR01 [L4]` + `Noble`/`Barrier` own-Front redirect ruling confirmation, `AR016 Crowd-Fueled Fighter` `8C/8B`, and `AR017 Friendly Combatant`).
2. **Wave-2 (`+ Machines`) Readiness Audit (When Requested):** Prepare `Wave 1 + Machines` (`120`-card, 4-faction) symmetric meta benchmarks once Wave-1 human feedback stabilizes.
3. **Set 2 `"Alliance"` Pre-Design (Deferred Until Requested):** Collaborate with Track 2 and Track 5 on dual-faction Loyalty & deckbuilding rules once Set 1 waves are locked.

## Sync & Safety Reminder
- Always run `npm.cmd run import-decks` and `npm.cmd run check` after editing `data/playtest-decks.csv`, and stage only Track 3 files before committing.
