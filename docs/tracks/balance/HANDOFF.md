# Track 3 Handoff — Card Balance & Meta Lab (`Remnants [3]`)

> **Read first:** `AGENTS.md`, `docs/tracks/README.md`, `docs/tracks/manager/HANDOFF.md` (for live peer Track IDs & Wave 1 Soft-Launch status), `docs/CANON_RULINGS.md`, and `docs/AI_GUIDELINES.md`.

## Scope & File Ownership
- **Write scope (exclusive):**
  - `src/data/**` (`src/data/raw/seedTabs.json`, `src/data/raw/playtestDecks.json`, data parsers/importers)
  - `data/playtest-decks.csv` (always re-import via `npm.cmd run import-decks` after editing!)
  - `docs/balance/**` (balance reports, patch proposals, meta matrix logs)
  - `docs/tracks/balance/HANDOFF.md`
- **Read-only tools:** `npm.cmd run sim -- --matrix ...`, `npm.cmd run sim -- --ab ...` (never edit `src/sim/**`, `src/engine/**`, or `src/components/**`).
- **Handoff rule:** If a proposed card rework requires new or changed engine hooks, write a crisp spec in `docs/balance/` and route implementation to **Track 2** via **Track 0 (`Remnants [0]`)**.

## Critical Sequencing Rule
- **Never mutate `src/data/raw/seedTabs.json` or `data/playtest-decks.csv` directly on `main` while Track 1 is mid-training or another track has uncommitted work.** Draft balance proposals in `docs/balance/` or on a `track/balance-*` branch and merge only at user-approved **Balance Patch Sync** checkpoints coordinated through Track 0.

## Current Game & Balance Baseline (`Dec 14, 2026` — Wave 1 Soft Launch)
- **Live Two-Ring Soft Launch:**
  1. **Ring 1 — Public Wave 1 Beta (`PUBLIC_BETA_FORMAT = 'wave1'`, `Kingdom · Sorcerers · Arena`):** `90` playable cards (`30 KG + 30 SR + 30 AR`). **`19 / 82`** bundled playtest decks are **100% strictly Wave-1 legal** (zero Zal, zero off-wave `LR0` splashes), covering all 3 pure `L4`s (`3 Pure KG L4`, `6 Pure SR L4`, `3 Pure AR L4`) and all 3 Wave-1 hybrid pairs (`3 KG/SR`, `2 KG/AR`, `2 SR/AR` across `L2/L2` & `L3/L1`). Default public starters: `#17 Wave 1 Even Kingdom (Palisade Launch Legal)` vs `#9 Agro Arena Kingdom` (dead-even `2–2` [`50%`] H2H). *(Optional polish note: `#3 Arena Ramp` currently contains `1x GH029 Fodder`; swapping that 1 slot to `AR030` or adding a Wave-1 `Arena Ramp` clone makes it Wave-1 legal if desired.)*
  2. **Ring 2 — Invite-Only Extended Beta Vault (`format = 'full'`):** All `270` playable cards + `16` Rules cards + **`82` zero-duplicate curated 40-card playtest decks** (`data/playtest-decks.csv` → `src/data/raw/playtestDecks.json`), covering **`Core-16` (`#1`–`#16`: 8 Pure Flagships + 8 Multi-Faction/Zal Pillars)**, **`21/21` (`100%`) non-Zal dual-faction pairs**, Zal Core / `+Zal`, `ZL003` Void/Purity, and Wacky/Rogue lists. Legacy `starter-*` decks are retired from UI/balance workflows.
- **Shipped Patches & Reference Reports (`docs/balance/`):**
  - **Balance Patch 1 (`BALANCE_PATCH_1_DEC13.md`):** Shipped 12 updates (`MC013`, `MC006`, `MC020`, `MC002`, `KG001`, `SR015 Lockdown` rework, `SR013 Numb`, `GH019`, `RA022`, `RA020`, universal `ZL029 Subjugate` outside-field tax) + single-pass `0-DUR` batch fix (`CN019`/`CN020`).
  - **Balance Patch 2 (`BALANCE_PATCH_2_ZAL_DEC14.md` & `ZAL_OVERNIGHT_EVOLUTION_DEC14.md`):** Shipped `MC004 Drone Cannon` (`2 → 1` DMG, bringing `Full Machines` from `94.6% → 76.8%` into parity with `Even Kingdom` while enabling `GH018 Raptortoise` counterplay) + 12 Zal reworks (`ZL001 Mirror`, `ZL002 Chimera` bipartite `X` + card-effect immunity, `ZL003 Purity` `(Hand)` L0/L1 restoration + `2/2` 0-Loyalty tokens, `ZL005 + CNR01 [L2]` dual-face ruling, `ZL016`, `ZL017`, `ZL019`, `ZL023`, `ZL024`, `ZL026`, `ZL027`, `ZL028`, `ZL030`).
  - **6,472-Game `Core-16`, `Wave-1` & `Deck-Based Gameplans` Benchmark (`CORE16_WAVE1_AND_GAMEPLAN_REPORT_DEC14.md`):** Symmetric turn clock (`median=7, mean=9.1`), healthy P1/P2 split (`~52% / 46%`), and `92.2%` `champion` win rate over legacy heuristic.
- **Locked Designer Balance Pillars (Never Violate):**
  - **Target Game Clock:** `4–5` turns baseline for proactive tabletop aggro/tempo; `7–10` turns for digital midrange/ramp/control; prevent Turn-20+ non-interactive prison stalls from dominating.
  - **`GHR01` Lore/Rules Pillar:** Gene Hunters **intentionally have NO `[L2]` and NO `[L4]` Faction Rules** (cross-faction assimilators; `LR4` cards exist for dedicated GH builds). Never propose adding `[L2]` or `[L4]` rules to `GHR01`.
  - **`ZLR01` (L4 + Zal = 6-card opening hand):** Validated across A/B matrices and kept canonical.
  - **Staged Wave Order (`RELEASE_PLAN_DRAFT.md`):** Wave 1 (`KG · SR · AR`) → Wave 2 (`+ Machines`) → Wave 3 (`+ Reanimators`) → Wave 4 (`+ Gene Hunters`) → Wave 5 (`+ Chronites`) → Wave 6 (`+ Zal`) → Set 2 (`"Alliance"` Dual-Faction cards).

## Priority Next Milestones
1. **Human Live 1v1 Playtest Synthesis:** Weigh real impressions from Alex + playtester friend 1v1 sessions (and early Wave-1 public beta games) ahead of pure bot horizon artifacts when proposing surgical tweaks.
2. **Wave-1 (`KG · SR · AR`) Micro-Balance Watch:** Monitor Pure `AR L4` vs `Even Kingdom` / `15-Spell SR L4` in human Wave-1 play (where human Crowd floating and `Desperation Dinosaur` / `Halftime Show` timing outperform 2-ply search) and prepare surgical Wave-1 or Wave-2 (`Machines`) patch tables only if human testing confirms a gap.
3. **Set 2 `"Alliance"` Pre-Design (Deferred Until Requested):** Collaborate with Track 2 and Track 5 on dual-faction Loyalty & deckbuilding rules once Set 1 waves are locked.

## Sync & Safety Reminder
- Always run `npm.cmd run import-decks` and `npm.cmd run check` after editing `data/playtest-decks.csv`, and stage only Track 3 files before committing.
