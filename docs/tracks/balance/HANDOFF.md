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

## Current Baseline (Synced to `main`)
- **Canonical card pool & 51-deck bundled playtest roster:** 270 playable cards + 16 Rules cards baked in `src/data/raw/seedTabs.json`; **51 unique 40-card playtest decks** (`data/playtest-decks.csv` → `src/data/raw/playtestDecks.json`), all 100% scripted, categorized via `PlaytestDeckEntry.category`, and preserving explicit `&l=` / `&z=` declarations (including `&l=NONE` 0-Loyalty Pure Zal Void decks, sub-4 Zal Loyalties, `2/2` Leading tie-breaks, and `ZL003` `Experiment: Purity` Void Card lists) via `parseDeckUrlDeclaration`:
  - **`Core Playtest` (15 decks):** Original designer CSV decks (`#1 Even Kingdom` through `#15 Full Gene Hunters`).
  - **`Pure L4` (14 decks):** 2 distinct mono-faction `L4` archetypes across all 7 non-Zal factions.
  - **`Hybrid L2+` (7 decks):** Dual-faction `L2/L2` synergy decks featuring every non-Zal faction twice.
  - **`Zal & +Zal` (9 decks):** 4 Zal-Core (`T=0` & low-Tax splashes) + 5 matched `+Zal` A/B variants (`Even Kingdom`, `Arena Ramp`, `Kingdom/Chronites L2/L2`, `Agro Arena/Kingdom L3/L1`, `Reanimators L4`).
  - **`Void / Purity` (2 decks):** Intentional `ZL003` `Experiment: Purity` Void Card decks (`0-Loyalty Purity + Archer/Deconstructor Ping` & `KG3 Noble + Purity + Keep Void Storm`).
  - **`Wacky / Rogue` (4 decks):** `All-L1 Rainbow (1/1/1/1) + Sympathizer`, `Single-Faction KG4 with 23 Off-Faction LR0 Cards`, `Void Anchor & Mana Destruction Mill-Lock`, and `Zero-Attack Firewall, Infiltrator & Cannon Fortress`.
- **Track 3 Full Ownership of Deck Theorycrafting & Balance Telemetry:** Track 3 now exclusively owns all custom deck creation, tournament/meta analysis, and structured balance proposals (archived 6,960+ game raw telemetry lives in Track 3's scratch `overnight_telemetry/` directory; published reports live in `docs/balance/THEORYCRAFT_DECK_COLLECTION.md` and `docs/balance/BALANCE_OPPORTUNITIES_DEC12.md`).
- **Retired legacy decks:** Legacy random AI Studio starter decks (`starter-*` / `createStarterDecks`) are retired from balance, sim, Bot Lab, and player UI workflows—all benchmarking and meta analysis focus exclusively on the canonical CSV playtest decks.
- **Written Rules, Faction Rules & Card Wording Errata Sync (Cross-Audit with Track 2):**
  - Synced `src/data/raw/seedTabs.json` across the 17 rulebook tabs, `CNR01`, `SRR01`, `RAR01` (`[L2]` non-Reanimators minions including Zal gain `Living`; `[L2] GS (Auto)` discard after mulligans; standard `OPT` `Living` Bury draw), `Clarifications #8`, `GA #10–#11`, `Battle Order #1`, `General Turn Order` (phase transitions / Faction `(Use)` rules do not open Reply Opportunities), `Core Concepts #13–#14`, and `General Keywords` (`destroy`, `orphan`, `set`, `target`), leaving `SRR02` orphaned-MP wording untouched pending designer discussion.
  - Applied designer-approved card buffs/errata in `Card List`: `GH010` Consumption Cube (`(Play): Unexhaust this card`), `SR020` Inhibitor (`up to 3 different minions`), `CANON_RULINGS.md` wording syncs (`CN008`, `CN038`, `GH013`, `ZL009`, `SR003`, `SR007`, `SR011`, `KG022`, plus `Clarifications #11` orphaned-MP vs slot-occupying inactive cards), name typo fixes (`MC015` Waste Reprocessor, `CN009` Unwieldy Disciple, `CN058` Obliterator), and 38 card grammar/typo cleanups across all 8 factions.
- **Overnight Custom Deck Theorycrafting & A/B Tournament Catalog (`docs/balance/THEORYCRAFT_DECK_COLLECTION.md`):**
  - Published **41 validated 40-card custom theorycrafted decks** (benchmarked across **6,960+ `champion` [`Gen-030` + Dec 12 tactical polish] games** alongside the 15 canonical CSV decks — 56 distinct decks total, `0 STUCK / 0 ENGINE_ERROR / 0 INVARIANT_VIOLATION`) spanning 6 categories: Pure L4 (14), Hybrid L2+ (8), Zal Core (4), Matched Zal A/B Pairs (10), Zal Void/Purity (2), and Wacky/Rogue (4), complete with Meta Gauntlet WRs, Peer Elo, `ID:QTY` quick codes, and shareable URLs.
  - **Initial `ZLR01` (L4 + Zal = 6-card start) A/B Telemetry:** Adding Zal at L4 carries a meaningful opening-hand tax on proactive tempo shells (`Even Kingdom` `84.2%` No-Zal vs `65.0%` +Zal), is roughly neutral on slower ramp (`Arena Ramp` `37.5%` vs `36.7%`), and slightly positive in Discard-synergy shells where `[L2]` grants `Living` to Zal minions (`Reanimators L4` `30.8%` No-Zal vs `31.7%` +Zal).
- **Known Balance Watchlist (from designer notes & early bot matrices):**
  - **`SR015` Lockdown:** Marked by the designer for a future rework (weak card + moving away from exact slot-number `#1 vs #3` targeting).
  - **Archetype / Deck Spread under Early Hybrid AI:** Top performers in the initial 12-deck matrix included Kingdom Chronites (`85.5%`), Drone Spam (`77.1%`), Full Machines (`75.5%`), Even Kingdom (`73.6%`), Agro Arena Kingdom (`72.5%`), while `Hand Destruction Sorcs` frequently stalled to turn cap and `Gene Converter Heaven` / `Full Reanimators` were sensitive to AI play skill. **Always distinguish "AI doesn't know how to pilot this deck yet" from "deck/card is actually weak"!**
  - **`ZLR01` (Zal + L4 = 6-card start):** Flagged to double-check with designer after live playtesting with `Reanimator Magic Tricks`.

## Priority Next Milestones
1. **15-Deck Baseline Telemetry Snapshot (`docs/balance/meta-baseline.md`):** Run a full 15-deck matrix using Track 1's strongest Bot Lab brain (`champion`), capturing per-deck WR, first-player advantage, average game length, and top over/under-performing & stranded cards (now including `#13 Full Chronites`, `#14 Full Zal`, and `#15 Full Gene Hunters`).
2. **Human vs. Bot Comparison:** Incorporate real playtest impressions from the user's friend-vs-friend matches so balance proposals reflect real human gameplay, not just bot search horizon artifacts.
3. **Structured Patch Proposals:** Organize proposed tweaks into clean, reviewable patch tables (`Card ID`, `Current`, `Proposed`, `Goal`, `Needs Engine Change?`).
4. **Expand Playtest Deck Roster:** Import additional tri-faction and hybrid decks into `data/playtest-decks.csv` as the user designs them.

## Sync & Safety Reminder
- After editing `data/playtest-decks.csv`, always run `npm.cmd run import-decks` and `npm.cmd run check`.
- Stage only Track 3 files before committing.
