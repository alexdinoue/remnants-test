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
- **Canonical card pool & 61-deck bundled playtest roster:** 270 playable cards + 16 Rules cards baked in `src/data/raw/seedTabs.json`; **61 unique 40-card playtest decks** (`data/playtest-decks.csv` → `src/data/raw/playtestDecks.json`), all 100% scripted, categorized via `PlaytestDeckEntry.category`, and preserving explicit `&l=` / `&z=` declarations (including `&l=NONE` 0-Loyalty Pure Zal Void decks, sub-4 Zal Loyalties, `2/2` Leading tie-breaks, and `ZL003` `Experiment: Purity` Void Card lists) via `parseDeckUrlDeclaration`:
  - **`Core Playtest` (15 decks):** Original designer CSV decks (`#1 Even Kingdom` through `#15 Full Gene Hunters`).
  - **`Pure L4` (18 decks):** 2+ distinct mono-faction `L4` archetypes across all 7 non-Zal factions (including Dec 13 evolved `GH L4` Cacupine/Beever & No-Zal `Gene Converter LR0 Swarm`, plus `20-Spell` and `15-Spell` `SR L4` builds).
  - **`Hybrid L2+` (13 decks):** Dual-faction `L2/L2` and `L3/L1` synergy decks across all non-Zal factions (including Dec 13 evolved `GH3/SR1`, `GH2/KG2`, `GH3/KG1`, `SR2/KG2`, `SR2/AR2`, and `SR3/KG1` builds).
  - **`Zal & +Zal` (9 decks):** 4 Zal-Core (`T=0` & low-Tax splashes) + 5 matched `+Zal` A/B variants (`Even Kingdom`, `Arena Ramp`, `Kingdom/Chronites L2/L2`, `Agro Arena/Kingdom L3/L1`, `Reanimators L4`).
  - **`Void / Purity` (2 decks):** Intentional `ZL003` `Experiment: Purity` Void Card decks (`0-Loyalty Purity + Archer/Deconstructor Ping` & `KG3 Noble + Purity + Keep Void Storm`).
  - **`Wacky / Rogue` (4 decks):** `All-L1 Rainbow (1/1/1/1) + Sympathizer`, `Single-Faction KG4 with 23 Off-Faction LR0 Cards`, `Void Anchor & Mana Destruction Mill-Lock`, and `Zero-Attack Firewall, Infiltrator & Cannon Fortress`.
- **Dec 13 GH & SR Multi-Cycle Deck & Bot Evolution Campaign (`docs/balance/GH_SR_EVOLUTION_LAB_DEC13.md`):**
  - Executed 3 deckbuilding waves (`34` custom GH & SR builds) + 2 full replay-autopsy Bot Lab coaching & evolutionary cycles (`Gen-030 -> Gen-032 -> Gen-035`, `Elo 1465.2 -> 1529.2`, `76.3%` WR vs `heuristic`, 10 GH/SR/Anti-Drone-Spam bot bugs fixed) with **zero card stat changes**:
    - **Sorcerers:** 20-Spell Pure `SR L4` climbed to **`45.8%`** Core-15 WR (`22-Spell` `43.3%`), 15-Spell `SR L4` hit **`71.7%`**, `SR2/KG2` hit **`73.3%`** (`7-1` vs Even Kingdom), `SR2/AR2` hit **`72.5%`**, and `SR3/KG1` hit **`56.7%`**.
    - **Gene Hunters:** `GH3/SR1` climbed to **`45.8%`** Core-15 WR (`2-2` vs `Drone Spam`, `AvgT=12.5`), `GH2/KG2` hit **`42.5%`**, 100%-GH `Pure GH L4` doubled `Full Gene Hunters` (`16.1% -> 38.3%`), `GH3/KG1` hit **`35.8%`**, and No-Zal `GH L4 Gene Converter LR0 Swarm` doubled `Gene Converter Heaven` (`14.3% -> 31.7%`).
- **Track 3 Full Ownership of Deck Theorycrafting & Balance Telemetry:** Track 3 now exclusively owns all custom deck creation, tournament/meta analysis, and structured balance proposals (archived 6,960+ game raw telemetry lives in Track 3's scratch `overnight_telemetry/` directory; published reports live in `docs/balance/THEORYCRAFT_DECK_COLLECTION.md` and `docs/balance/BALANCE_OPPORTUNITIES_DEC12.md`).
- **Retired legacy decks:** Legacy random AI Studio starter decks (`starter-*` / `createStarterDecks`) are retired from balance, sim, Bot Lab, and player UI workflows—all benchmarking and meta analysis focus exclusively on the canonical CSV playtest decks.
- **Written Rules, Faction Rules & Card Wording Errata Sync (Cross-Audit with Track 2):**
  - Synced `src/data/raw/seedTabs.json` across the 17 rulebook tabs, `CNR01`, `SRR01`, `RAR01` (`[L2]` non-Reanimators minions including Zal gain `Living`; `[L2] GS (Auto)` discard after mulligans; standard `OPT` `Living` Bury draw), `Clarifications #8`, `GA #10–#11`, `Battle Order #1`, `General Turn Order` (phase transitions / Faction `(Use)` rules do not open Reply Opportunities), `Core Concepts #13–#14`, and `General Keywords` (`destroy`, `orphan`, `set`, `target`), leaving `SRR02` orphaned-MP wording untouched pending designer discussion.
  - Applied designer-approved card buffs/errata in `Card List`: `GH010` Consumption Cube (`(Play): Unexhaust this card`), `SR020` Inhibitor (`up to 3 different minions`), `CANON_RULINGS.md` wording syncs (`CN008`, `CN038`, `GH013`, `ZL009`, `SR003`, `SR007`, `SR011`, `KG022`, plus `Clarifications #11` orphaned-MP vs slot-occupying inactive cards), name typo fixes (`MC015` Waste Reprocessor, `CN009` Unwieldy Disciple, `CN058` Obliterator), and 38 card grammar/typo cleanups across all 8 factions.
- **Overnight Custom Deck Theorycrafting & A/B Tournament Catalog (`docs/balance/THEORYCRAFT_DECK_COLLECTION.md`):**
  - Published **41 validated 40-card custom theorycrafted decks** (benchmarked across **6,960+ `champion` [`Gen-030` + Dec 12 tactical polish] games** alongside the 15 canonical CSV decks — 56 distinct decks total, `0 STUCK / 0 ENGINE_ERROR / 0 INVARIANT_VIOLATION`) spanning 6 categories: Pure L4 (14), Hybrid L2+ (8), Zal Core (4), Matched Zal A/B Pairs (10), Zal Void/Purity (2), and Wacky/Rogue (4), complete with Meta Gauntlet WRs, Peer Elo, `ID:QTY` quick codes, and shareable URLs.
  - **Initial `ZLR01` (L4 + Zal = 6-card start) A/B Telemetry:** Adding Zal at L4 carries a meaningful opening-hand tax on proactive tempo shells (`Even Kingdom` `84.2%` No-Zal vs `65.0%` +Zal), is roughly neutral on slower ramp (`Arena Ramp` `37.5%` vs `36.7%`), and slightly positive in Discard-synergy shells where `[L2]` grants `Living` to Zal minions (`Reanimators L4` `30.8%` No-Zal vs `31.7%` +Zal).
- **Known Balance Watchlist & Designer Pillars (Updated Dec 12):**
  - **Target Game Clock:** **4–5 turns** is the intended tabletop baseline clock for proactive decks (e.g. Even Kingdom, Machines); for digital play, we want selective room for control/ramp decks to go longer (**Turn 7–10**) without letting Turn-20+ pure stall/prison decks dominate.
  - **Gene Hunters Lore/Rules Pillar (`GHR01`):** `GHR01` **intentionally has NO `[L2]` and NO `[L4]` Faction Rules** (Gene Hunters assimilate across factions rather than acting as a "pure" rule-gated faction; `LR4` cards exist for players chasing dedicated L4 GH builds). Do **not** propose adding `[L2]` or `[L4]` Faction Rules to `GHR01`; prioritize Bot Lab coaching (`docs/balance/BOT_COACHING_BRIEF_DEC12.md` — tucking `Gene` engines under durable/no-HP hosts, `GENE_L3_MOVE_ANY`, `Roaming Researcher` tutoring) before changing GH card numbers.
  - **`AR019` Desperation Dinosaur (`12B`):** Confirmed strong/worthwhile in human play (float Crowd Members across opponent's turn + board wipe = 3 turns of resources -> immediate `8` DMG attack + `8` Crowd Members refunded). Bot stranding (`87%`) was caused by `hybridBot.ts` capping Crowd Members at 4 and prematurely tapping on own turn (`docs/balance/BOT_COACHING_BRIEF_DEC12.md`).
  - **Machines Surgical Scope:** Machines lives on a snowball knife-edge (historically swung from very weak to very strong). Focus surgical theorycraft (`docs/balance/THEORYCRAFT_BALANCE_SKETCHES_DEC12.md`) narrowly on non-interactive Drone + Ping / Pacifist Burn force-wins (`MC004`, `MC013`, `MC002`, `MC006`) rather than gutting `MCR01`.
  - **Even Kingdom (`KG001` Firestorm) & `KG2/CN2`:** Watch `Firestorm`'s face-burn reach + board-reset ceiling once bots push `LV7–9` properly, and monitor `KG2/CN2` (`[L2] Pay` + `CN` tempo).
  - **Spell-Themed Sorcerers & `SR015` Lockdown:** Explore `SR015` Lockdown rework concepts (`docs/balance/THEORYCRAFT_BALANCE_SKETCHES_DEC12.md`) that help Back-spell Sorcerers survive wide `1–2 HP` swarms without over-buffing `Minion Sorcs`.
  - **`ZLR01` (Zal + L4 = 6-card start):** Validated across 1,450 controlled A/B games (`Even Kingdom` punished, `Arena Ramp +Zal` `82%` H2H, `Reanimators +Zal` `52%` H2H) — recommended to stay canonical.

## Priority Next Milestones
1. **15-Deck Baseline Telemetry Snapshot (`docs/balance/meta-baseline.md`):** Run a full 15-deck matrix using Track 1's strongest Bot Lab brain (`champion`), capturing per-deck WR, first-player advantage, average game length, and top over/under-performing & stranded cards (now including `#13 Full Chronites`, `#14 Full Zal`, and `#15 Full Gene Hunters`).
2. **Human vs. Bot Comparison:** Incorporate real playtest impressions from the user's friend-vs-friend matches so balance proposals reflect real human gameplay, not just bot search horizon artifacts.
3. **Structured Patch Proposals:** Organize proposed tweaks into clean, reviewable patch tables (`Card ID`, `Current`, `Proposed`, `Goal`, `Needs Engine Change?`).
4. **Expand Playtest Deck Roster:** Import additional tri-faction and hybrid decks into `data/playtest-decks.csv` as the user designs them.

## Sync & Safety Reminder
- After editing `data/playtest-decks.csv`, always run `npm.cmd run import-decks` and `npm.cmd run check`.
- Stage only Track 3 files before committing.
