# Remnants TCG — Living Verified Meta State (`Wave 1` & `Full Set 1`)

> **Living Source of Truth:** This document tracks the **last verified competitive simulation meta state** across both **Ring 1 (`Wave 1 Public Beta`)** and **Ring 2 (`Full Set 1 Release`)** so win rates, matchup splits, turn clocks, and balance watchlists stay out of player-facing deck descriptions (`data/playtest-decks.csv`).
>
> - **Last Verified Wave-1 Matrix Stamp:** `Dec 15, 2026` — `ec7a1e3` (Wave-1 Sorcerers 7-Card Patch + `#3 Arena Ramp` Wave-1 legality fix) + `23c7c59` (3.5-Iteration Arena Bot Mastery & 89-Deck Catalog, `1,300`-game symmetric matrix). *(Post-Playtest #1 rules/bot sync merged @ `d8fd58b`.)*
> - **Last Verified Full-Set (`Core-16`) Matrix Stamp:** `Dec 14–15, 2026` — `f13abf6` (`Deck-Based Gameplans` AI `960`-game `Core-16` symmetric matrix) + `23c7c59` (`Core-16` Sanity Gauntlet for `#83`–`#89`) + `b065edc` (`1,968`-game All-8-Faction Ceiling & Top-8 Gauntlet audit).
> - **Simulation Methodology:** `champion` (`hybridBot` / `data/ai/champion.json`) mirror matches using seat-swapped matched Mulberry32 seeds (`P1` and `P2` on every seed, `maxTurns = 40`, `0` `STUCK` / `ENGINE_ERROR` / `INVARIANT_VIOLATION`).
> - **How to Update After Future Balance / AI Checkpoints:**
>   1. Run the Wave-1 or `Core-16` symmetric matrix via `npm.cmd run sim -- --matrix ...` (`NotificationTimeoutSeconds: 180`).
>   2. Update the commit/date stamp, macro health table, and per-deck standings below.
>   3. **Never** write win rates, tier labels, turn counts, or patch notes into `data/playtest-decks.csv` (`How to Play` is strictly player-facing strategy guidance).

---

## 1. Wave 1 Public Beta (`Kingdom · Sorcerers · Arena` — `90` Cards, `26` Legal Decks)

### 1.1 Wave-1 Macro Health (`1,300` Symmetric Games · `100` Games/Deck @ `23c7c59`)

| Metric | Verified Value (`23c7c59`) | Target Band | Status |
|:---|:---:|:---:|:---|
| **First-Player (`P1`) Win %** | **`55.1%`** (`716 / 1,300`) | `50%–55%` | Healthy proactive edge; countered by `(Re, Play)` & `(Hand)` replies |
| **Second-Player (`P2`) Win %** | **`44.3%`** (`576 / 1,300`) | `44%–50%` | All 3 factions hold competitive `P2` conversion |
| **Turn-40 Draw / Stall Rate** | **`0.6%`** (`8 / 1,300`) | `< 2.0%` | `1,292 / 1,300` clean `GAME_OVER` finishes (`6` `TURN_CAP`, `2` `ACTION_CAP`) |
| **Turn Clock (`p25 / Median / Mean / p75`)** | **`6 / 8 / 9.25 / 11` turns** | `7–10` turns | Squarely inside digital midrange target |
| **Factions With Multiple `>= 50%` Decks** | **`3 / 3` (`KG`, `AR`, `SR`)** | `3 / 3` | Pure `L4`s and hybrids viable across all 3 launch factions |

### 1.2 Wave-1 Archetype Family vs. Family Matrix (`1,300` Games)

| Row Family \ Opponent Family | Pure `KG L4` (`3`) | Pure `SR L4` (`6`) | Pure Mono-`AR4` (`5`) | Pure `AR4 + LR0` (`3`) | `AR`-Core Hybrids (`6`) | `KG/SR` Hybrids (`3`) |
|:---|:---:|:---:|:---:|:---:|:---:|:---:|
| **Pure `KG L4` (`#17,#18,#19`)** | — | `60-12-0` (**83.3%**) | `51-8-1` (**85.0%**) | `22-13-1` (**61.1%**) | `41-31-0` (**56.9%**) | `28-8-0` (**77.8%**) |
| **Pure `SR L4` (`#2,#20–#24`)** | `12-60-0` (16.7%) | — | `54-66-0` (45.0%) | `33-38-1` (45.8%) | `50-94-0` (34.7%) | `44-28-0` (**61.1%**) |
| **Pure Mono-`AR4` (`#3,#25–#27,#83`)** | `8-51-1` (13.3%) | `66-54-0` (**55.0%**) | — | `9-48-3` (15.0%) | `35-85-0` (29.2%) | `23-37-0` (38.3%) |
| **Pure `AR4 + LR0` (`#84,#85,#86`)** | `13-22-1` (**36.1%**) | `38-33-1` (**52.8%**) | `48-9-3` (**80.0%**) | — | `33-37-2` (45.8%) | `26-10-0` (**72.2%**) |
| **`AR`-Core Hybrids (`#9,#39,#42,#43,#87,#88`)** | `31-41-0` (**43.1%**) | `94-50-0` (**65.3%**) | `85-35-0` (**70.8%**) | `37-33-2` (**51.4%**) | — | `49-23-0` (**68.1%**) |
| **`KG/SR` Hybrids (`#10,#40,#41`)** | `8-28-0` (22.2%) | `28-44-0` (38.9%) | `37-23-0` (**61.7%**) | `10-26-0` (27.8%) | `23-49-0` (31.9%) | — |

### 1.3 Full `26`-Deck Wave-1 Standings (`100` Games / Deck)

| Rank | Deck `#` | Deck Name | Loyalty | Wave-1 WR (`W-L-D`) | `P1 / P2` | AvgT | Key Matchup Splits & Progression Notes |
|---:|---:|:---|:---|:---:|:---:|---:|:---|
| 1 | `#17` | KG L4: Wave 1 Even Kingdom (Palisade Launch Legal) | `KG:4` | **85.0%** (`85-15-0`) | `88% / 82%` | `10.1` | Wave-1 ceiling anchor; `1-3` vs `#88 AR3/SR1`, `2-2` vs `#85` & `#3` |
| 2 | `#18` | KG L4: Noble Cavalry & Ramp | `KG:4` | **82.0%** (`82-18-0`) | `86% / 78%` | `10.0` | `2-2` vs `#88 AR3/SR1` & `#85 AR4+LR0`, `1-3` vs `#9 Agro AR3/KG1` |
| 3 | `#87` | Hybrid AR3/KG1: Wave 1 Palisade Shelter, Beverage & Legends | `AR:3, KG:1` | **81.0%** (`81-17-2`) | `84% / 78%` | `11.4` | `4-0` vs `#9 Agro AR3/KG1`, `3-1` vs `#2` & `#21`, `57.1%` (`8-6`) vs W1 Top-7 |
| 4 | `#88` | Hybrid AR3/SR1: Wave 1 Deconstructor, Siphon, Shotter & Clowns | `AR:3, SR:1` | **71.0%** (`71-29-0`) | `80% / 62%` | `8.8` | **Beats `#17 Even Kingdom` `3-1`**, `2-2` vs `#18` & `#2`, `3-1` vs `#9` & `#21`, `4-0` vs `#10` |
| 5 | `#9` | Agro Arena Kingdom | `AR:3, KG:1` | **70.0%** (`70-30-0`) | `82% / 58%` | `8.4` | `3-1` vs `#18 Noble`, fast wide pressure (`73.7%` in 20-deck W1 baseline) |
| 6 | `#39` | Hybrid SR2/AR2: Maneater, Enforcer, Wraith & Conjure | `SR:2, AR:2` | **64.0%** (`64-36-0`) | `64% / 64%` | `9.5` | Zero seat skew (`64%/64%`); premier anti-swarm midrange |
| 7 | `#86` | AR L4: Wave 1 LR0 Control Brawl (Barricade, Shotter & Grappler) | `AR:4` | **63.0%** (`63-33-4`) | `66% / 60%` | `11.5` | `#1` Pure `AR L4` in Wave 1; `4-0` vs `#9 Agro AR3/KG1`, `50.0%` (`7-7`) vs W1 Top-7 |
| 8 | `#85` | AR L4: Wave 1 LR0 Anti-Kingdom Vanguard, Eager & Shotter | `AR:4` | **61.0%** (`61-39-0`) | `64% / 58%` | `8.7` | `2-2` vs `#17` & `#18` (`8-8` vs `#17` & `11-5` [`68.8%`] vs `#2` in 16g H2H), `4-0` vs `#10` |
| 9 | `#26` | AR L4: Mono-Arena Double-Dino, Showoff & Halftime | `AR:4` | **53.0%** (`53-43-4`) | `58% / 48%` | `11.3` | `#1` Mono-`AR4` (`+31.9pp` over R1); `3-1` vs `#2`, `4-0` vs `#10`, `57.1%` (`8-6`) vs W1 Top-7 |
| 10 | `#21` | SR L4: Construct & Whirling Artillery | `SR:4` | **51.0%** (`51-49-0`) | `64% / 38%` | `9.3` | `#1` Pure `SR L4` in post-Arena Wave 1 (`67.1%` pre-Arena mastery) |
| 11 | `#24` | SR L4: Reforger, Reset, Puppeted Golem & Mana Leech | `SR:4` | **50.0%** (`50-50-0`) | `58% / 42%` | `10.0` | Rock-steady attrition (`51.3%` in 20-deck W1 baseline) |
| 12 | `#2` | SR L4: 15-Spell Overload, Siphon, Wraith & Construct | `SR:4` | **49.0%** (`49-51-0`) | `56% / 42%` | `8.6` | Flagship spell-tempo `SR4` (`67.1%` pre-Arena mastery; `2-2` vs `#88`, `#85`, `#3`) |
| 13 | `#10` | Hybrid SR2/KG2: Fireball, Mage, Crossbowman & Conjure | `KG:2, SR:2` | **49.0%** (`49-51-0`) | `58% / 40%` | `7.8` | Interactive burn-control (`57.9%` in 20-deck W1 baseline) |
| 14 | `#19` | KG L4: Keep Vanilla Cantrip Legion | `KG:4` | **47.0%** (`47-51-2`) | `56% / 38%` | `11.9` | Fair textless cantrip midrange (`53.9%` in 20-deck W1 baseline) |
| 15 | `#84` | AR L4: Wave 1 LR0 Proactive Dino, Barricade & Grappler | `AR:4` | **46.0%** (`46-51-3`) | `50% / 42%` | `11.4` | `8-8` (`50.0%`) vs `#17 Even KG` & `9-7` (`56.3%`) vs `#2 15-Spell` in 16g H2H |
| 16 | `#3` | Arena Ramp | `AR:4` | **45.0%** (`45-55-0`) | `52% / 38%` | `8.8` | Untouched ramp list (`+27.9pp` from `17.1%`); `2-2` vs `#17` & `#2`, `3-1` vs `#21` |
| 17 | `#43` | Hybrid AR3/SR1: Wave 1 Solo Champion, Maneater & Deconstructor | `AR:3, SR:1` | **43.0%** (`43-57-0`) | `48% / 38%` | `7.9` | `42.9%` (`6-8`) vs W1 Top-7 (`1-1` vs `#17`, `2-0` vs `#9` & `#10`) |
| 18 | `#40` | Hybrid SR3/KG1: Palisade, Mana Battery, Wraith & Spells | `SR:3, KG:1` | **42.0%** (`42-58-0`) | `56% / 28%` | `8.8` | Defensive spell-control (`55.3%` in 20-deck W1 baseline) |
| 19 | `#22` | SR L4: Implode, Enforcer & Wraith Control | `SR:4` | **40.0%** (`40-60-0`) | `46% / 34%` | `9.0` | Heavy removal control (`59.2%` in 20-deck W1 baseline) |
| 20 | `#20` | Minion Sorcs | `SR:4` | **39.0%** (`39-61-0`) | `46% / 32%` | `9.3` | Board-first `SR4` (`56.6%` in 20-deck W1 baseline) |
| 21 | `#27` | AR L4: Beverage Distributor, Comeback Champ & Fan Favorite | `AR:4` | **38.0%** (`38-62-0`) | `42% / 34%` | `8.7` | `+15.6pp` over R1; beats both `#2 15-Spell` (`3-1`) and `#21 Construct` (`3-1`) |
| 22 | `#41` | Hybrid KG3/SR1: Wave 1 Noble, Cavalry & Deconstructor | `KG:3, SR:1` | **27.0%** (`27-73-0`) | `30% / 24%` | `7.5` | Proactive Noble + building-hate hybrid (`52.6%` pre-patch W1) |
| 23 | `#42` | Hybrid AR2/KG2: Wave 1 Crossbowman, Wizard, Maneater & Champ | `AR:2, KG:2` | **27.0%** (`27-73-0`) | `26% / 28%` | `7.0` | `+15.2pp` over R1; `35.7%` (`5-9`) vs W1 Top-7 (`2-0` vs `#10`) |
| 24 | `#23` | SR L4: Enshroud, Reconstitute, Overload & Construct Scale | `SR:4` | **24.0%** (`24-75-1`) | `28% / 20%` | `8.3` | High-skill Oblivion-fog recursion (`3-1` vs `#1 Even KG` in Full-Set tests) |
| 25 | `#25` | AR L4: Solo Champion, Give Prize & Encore | `AR:4` | **24.0%** (`24-76-0`) | `22% / 26%` | `8.3` | Combo-OTK showcase (`28.6%` vs W1 Top-7, `2-0` vs `#39`) |
| 26 | `#83` | AR L4: Mono-Arena Taunting, Tag Partner, Solo Champ & Encore | `AR:4` | **21.0%** (`21-79-0`) | `22% / 20%` | `8.1` | `AR001` (`33.3%` CastWR) & `AR004` combo showcase (`35.7%` vs W1 Top-7, `1-1` vs `#18`) |

### 1.4 Current Wave-1 Balance Watchlist (Await Human 1v1 Playtest Data)

1. **Pure `KG L4` Ceiling vs Pure `SR L4` (`83.3%` in 2-Ply Bot Play):** While Arena checks Kingdom cleanly (`#88` `3-1` vs `#17`, `#85` `2-2` vs `#17` & `#18`, `#9` `3-1` vs `#18`, `#3` `2-2` vs `#17`), 2-ply bot search under-pilots multi-turn Sorcerers `Implode` / `Enshroud` / `Overload` setups against mana-less `KGR01` progression + `Noble`. Evaluate human Sorcerers vs Kingdom 1v1 games before adjusting Kingdom.
2. **`ARR01 [L4]` + Opponent `KG016 Noble` / `KG002 Barrier` Own-Front Redirect:** Because `ARR01 [L4]` permits attacking your own Front, an opponent's `Noble` or `Barrier` can legally redirect an `[L4]` Arena attacker into another friendly Front unit. Confirm with Alex whether this flavorful counterplay quirk stays canonical.
3. **Softest `[L2]` Arena Flex Slot (`AR016 Crowd-Fueled Fighter` `8C or 8B` `3/3`, `18.9%` CastWR; `AR013 Solo Champion` `5C` `3/5`, `19.0%` CastWR):** Potential `7C or 7B` (or `3/4`) Wave-2 polish candidate if human deckbuilders skip `AR016`.
4. **`AR017 Friendly Combatant` (`L1 3C` `2/2`, `16.7%` CastWR):** Symmetrical `+2 HP` survival buff makes `AR017` narrower than `AR022` / `AR008` in proactive Cheer curves.

---

## 2. Full Set 1 Release (`All 8 Factions + Zal` — `270` Cards, `89` Bundled Decks)

### 2.1 `Core-16` All-Set Benchmark Summary (`960` Symmetric Games · `120` Games/Deck @ `f13abf6`)

- **Macro Health:** `P1 = 55.2%` · `P2 = 43.3%` · `Draws = 1.5%` · Turn Quartiles **`p25 = 5T / median = 7T / mean = 8.52T / p75 = 10T`** (`115` comeback wins from `<= 4 HP`; `champion` beats legacy `heuristic` **`59-5-0` [`92.2%`]**).
- **Historical Benchmark Key in the 89-Deck Table Below:**
  - **`Core-16 WR`:** Symmetric `960`-game round-robin (`#1`–`#16`, `120` games/deck) or `32`-game / `14`-game `Core-16` Gauntlet test (`f13abf6` / `23c7c59`).
  - **`Core-15 WR` / `Top-8 WR`:** Pre-`Core-16` `1,968`-game & overnight Zal/GH/SR campaign benchmarks (`b065edc`), where `Core-15` included 4 weak legacy brews (`~70%–80%` `Core-15 WR` ≈ `50%–62%` `Top-8` peer Gauntlet WR).
- **Full-Set Balance Watchlist:**
  1. **`Chronites [L2]` Tempo-Burn & `Flatten` Hybrids (`#12 CN3/SR1` `86.7%` `Core-16`, `AvgT=5.9`; `#55 MC2/CN2` `90.6%` vs `Core-16`, `AvgT=6.5`):** Combining `CNR01 [L2]` (`+1 Draw`, direct-Future `CN054 Flatten` / `CN004 Contract`, and `Past`-row attacks) with `CN031 Chronite Prism` or `MC016 Striker` overkill trample is the highest-ceiling engine in Full Set 1.
  2. **`Machines` Tier-1 Band (`#4 Full Machines` `72.5%` `Core-16`, `#15 Drone Spam` `70.8%` `Core-16`, `#28 Zapper/Striker Grid` `90.0%` `Core-15`, `#70 MC3+Zal` `71.9%` `Top-8`):** `MC004 Drone Cannon` (`2 → 1` DMG) brought Machines down from `94.6%` into a beatable `70.8%–72.5%` Tier-1 band (`#14 GH2/MC2+Zal` sweeps `Drone Spam` `4-0` and beats `Full Machines` `3-1`).
  3. **Pure `Reanimators L4` (`15.0%` `Core-16` / `36.7%` `Core-15`) vs `Reanimators [L2]` Hybrids (`#13 RA2/MC2` `61.7%` `Core-16`, `#50 SR2/RA2` `81.3%` Pool A):** Monitor in human play whether `RAR01`'s `2 Reanimators cards from hand/turn` cap (`+1 per 8 discard`) over-throttles Pure `RA L4` relative to `RA2` hybrids.

### 2.2 Complete `89`-Deck Verified Performance Reference (`#1`–`#89`)

| `#` | Deck Name | Category | Loyalty | Format | `Core-16` / `Core-15` WR | `Top-8` / Gauntlet WR | `Wave-1` WR | AvgT | Verified Matchup Splits & Benchmark Notes |
|---:|:---|:---|:---|:---:|:---:|:---:|:---:|---:|:---|
| 1 | Even Kingdom | Core Playtest | `KG:4` | Full | **56.7%** `C16` (`70.5%` `C15`) | `1.8%` P1/P2 gap | — | `10.2` | `68-47-5` in `Core-16` (uses `4x GH028`); checked by `Machines` & `CN` hybrids |
| 2 | SR L4: 15-Spell Overload, Siphon, Wraith & Construct | Core Playtest | `SR:4` | **Wave 1** | **48.3%** `C16` (`71.7%` `C15`) | — | **49.0%** (`49-51-0`) | `8.6` | `58-62-0` in `Core-16`; `67.1%` pre-Arena W1; `2-2` vs `#88`, `#85`, `#3` |
| 3 | Arena Ramp | Core Playtest | `AR:4` | **Wave 1** | **16.7%** `C16` (`35.7%` `C15`) | `28.6%` (`4-10`) W1-T7 | **45.0%** (`45-55-0`) | `8.8` | `+27.9pp` W1 surge after Arena Bot Mastery; `2-2` vs `#17` & `#2`, `3-1` vs `#21` |
| 4 | Full Machines | Core Playtest | `MC:4` | Full | **72.5%** `C16` (`83.9%` `C15`) | `59.4%` Pool B | — | `7.1` | `87-32-1` in `Core-16`; `7-0-1` vs `#1 Even KG` (`C15`); `1-3` vs `#14 GH2/MC2+Z` |
| 5 | RA L4: Summoning Stone, Cadaver & Foundation Blitz | Core Playtest | `RA:4` | Full | **15.0%** `C16` (`36.7%` `C15`) | — | — | `10.4` | `#1` Pure `RA L4` in bot play (`18-97-5` `Core-16`) |
| 6 | GH L4: Human 2-Starter Husk, Jelleagle, Cube & Lifeform | Core Playtest | `GH:4` | Full | **25.0%** `C16` (`46.7%` `C15`) | `25.0%` Top-8 | — | `8.3` | `30-88-2` `Core-16`; `2-2` split vs `#1 Even Kingdom` (only 2 zero-cost starters) |
| 7 | Full Chronites | Core Playtest | `CN:4` | Full | **16.7%** `C16` (`58.9%` `C15`) | `0.0%` P1/P2 skew | — | `6.7` | `6-2` vs `KG2/CN2` & `5-3` vs `Minion Sorcs` in `Core-15` (`#38` is stronger pure `CN4`) |
| 8 | Zal Core: Pure 0-Loyalty Barracks, Monument & Teleporter | Core Playtest | `0-Loy + Zal` | Full | **25.8%** `C16` (`60.0%` `C15`) | — | — | `11.7` | `31-85-4` `Core-16`; flagship attrition 0-Loyalty Zal list |
| 9 | Agro Arena Kingdom | Core Playtest | `AR:3, KG:1` | **Wave 1** | **60.0%** `C16` (`77.7%` `C15`) | `50.0%` (`7-7`) C16-G | **70.0%** (`70-30-0`) | `8.4` | `72-46-2` `Core-16`; `1-1` vs `#4 Full Machines`, `2-0` vs `#1 Even KG` & `#16` |
| 10 | Hybrid SR2/KG2: Fireball, Mage, Crossbowman & Conjure | Core Playtest | `KG:2, SR:2` | **Wave 1** | **59.2%** `C16` (`73.3%` `C15`) | — | **49.0%** (`49-51-0`) | `7.5` | `71-49-0` `Core-16`; `7-1` vs `#1 Even Kingdom` in `Core-15` (`80.0%` Suite B) |
| 11 | Hybrid AR2/CN2: Beverage Distributor, Tired Acolyte & Fighter | Core Playtest | `AR:2, CN:2` | Full | **43.3%** `C16` (`76.7%` `C15`) | `53.1%` Top-8 | — | `7.9` | `52-68-0` `Core-16` (`6.20` floated Crowds/game); `8-0` vs `Even Kingdom` lists in `C15` |
| 12 | Hybrid CN3/SR1: Contract, Chronite Prism & Deconstructor | Core Playtest | `CN:3, SR:1` | Full | **86.7%** `C16` (`90.0%` `C15`) | `96.7%` (`29-1`) Suite B | — | `5.9` | `#1` in `Core-16` (`104-16-0`); `8-0` vs `Even KG` lists, `2-2` vs `#4 Full Machines` |
| 13 | Hybrid RA2/MC2: Embalmed King, Living Zapper & Collector | Core Playtest | `MC:2, RA:2` | Full | **61.7%** `C16` (`68.3%` `C15`) | `57.8%` Top-8 | — | `9.9` | `#5` in `Core-16` (`74-41-5`); flagship `Living` + Machine Power engine |
| 14 | Hybrid GH2/MC2 (+Zal): Effect-Immune Chimera Host & Raptortoise | Core Playtest | `MC:2, GH:2 +Z` | Full | **68.3%** `C16` (`73.3%` `C15`) | `62.5%` Top-8 | — | `7.7` | `#4` in `Core-16` (`82-36-2`); **`4-0` vs `#15 Drone Spam`**, **`3-1` vs `#4 Full Machines`** |
| 15 | Drone Spam | Core Playtest | `MC:4 + Zal` | Full | **70.8%** `C16` (`85.7%` `C15`) | — | — | `7.2` | `#3` in `Core-16` (`85-35-0`); `4-4` vs `#4 Full Machines` & `#9 Agro AR3/KG1` in `C15` |
| 16 | Zal Void: 0-Loyalty Purity (Hand) L1 Soup & 4/4 Chimera | Core Playtest | `0-Loy + Zal` | Full | **61.7%** `C16` (`60.0%` `C15`) | `56.3%` Top-8 | — | `8.1` | `#6` in `Core-16` (`74-46-0`); `3-1` vs `#4 Full Machines` & `#1 Even KG` in Top-8 |
| 17 | KG L4: Wave 1 Even Kingdom (Palisade Launch Legal) | Pure L4 | `KG:4` | **Wave 1** | — | `82.9%` pre-patch W1 | **85.0%** (`85-15-0`) | `10.1` | `#1` in Wave-1 `26`-deck matrix (`86.8%` in 20-deck post-patch W1) |
| 18 | KG L4: Noble Cavalry & Ramp | Pure L4 | `KG:4` | **Wave 1** | `73.3%` `C15` | `81.6%` pre-patch W1 | **82.0%** (`82-18-0`) | `10.0` | `#2` in Wave-1 `26`-deck matrix; `#1` Pure `KG L4` vs Full-Set `Core-15` |
| 19 | KG L4: Keep Vanilla Cantrip Legion | Pure L4 | `KG:4` | **Wave 1** | `53.3%` `C15` | `53.9%` pre-patch W1 | **47.0%** (`47-51-2`) | `11.9` | `#14` in Wave-1 matrix; `Quarry -> Keep` textless cantrip engine |
| 20 | Minion Sorcs | Pure L4 | `SR:4` | **Wave 1** | `55.4%` `C15` (`62-49-1`) | `56.6%` 20-deck W1 | **39.0%** (`39-61-0`) | `9.3` | `7-1` vs Reanimators & `2-6` vs `#1 Even KG` in `Core-15` |
| 21 | SR L4: Construct & Whirling Artillery | Pure L4 | `SR:4` | **Wave 1** | — | `67.1%` 20-deck W1 | **51.0%** (`51-49-0`) | `9.3` | `#10` in Wave-1 matrix (`#1` Pure `SR L4` post-Arena mastery) |
| 22 | SR L4: Implode, Enforcer & Wraith Control | Pure L4 | `SR:4` | **Wave 1** | — | `59.2%` 20-deck W1 | **40.0%** (`40-60-0`) | `9.0` | `55.3%` pre-patch W1; heavy board-control `SR4` |
| 23 | SR L4: Enshroud, Reconstitute, Overload & Construct Scale | Pure L4 | `SR:4` | **Wave 1** | `25.0%` vs `C16` (`45.8%` `C15`) | `26.3%` 20-deck W1 | **24.0%** (`24-75-1`) | `8.3` | `3-1` vs `#1 Even KG` (`AvgT=11.4` in `C15`); doubled `C16` WR (`12.5%→25.0%`) after reactive fog fix |
| 24 | SR L4: Reforger, Reset, Puppeted Golem & Mana Leech | Pure L4 | `SR:4` | **Wave 1** | `50.8%` `C15` | `37.5%` Top-8 | **50.0%** (`50-50-0`) | `10.0` | `#11` in Wave-1 matrix (`+9.3%` lift from Gameplan AI) |
| 25 | AR L4: Solo Champion, Give Prize & Encore | Pure L4 | `AR:4` | **Wave 1** | `50.0%` `C15` | `28.6%` (`4-10`) W1-T7 | **24.0%** (`24-76-0`) | `8.3` | **4x** R1 Gauntlet WR (`7.1% → 28.6%`); `2-0` vs `#39 SR2/AR2`, `1-1` vs `#2` & `#21` |
| 26 | AR L4: Mono-Arena Double-Dino, Showoff & Halftime | Pure L4 | `AR:4` | **Wave 1** | `40.0%` `C15` *(v1)* | **57.1%** (`8-6`) W1-T7 | **53.0%** (`53-43-4`) | `11.3` | **`+31.9pp`** W1 surge (`21.1% → 53.0%`); `3-1` vs `#2`, `4-0` vs `#10`, `2-2` vs `#9` |
| 27 | AR L4: Beverage Distributor, Comeback Champ & Fan Favorite | Pure L4 | `AR:4` | **Wave 1** | — | `35.7%` (`5-9`) W1-T7 | **38.0%** (`38-62-0`) | `8.7` | `+15.6pp` W1 jump; **`3-1` vs `#2 15-Spell`** and **`3-1` vs `#21 Construct`** |
| 28 | MC L4: Zapper, Striker & Firewall Grid | Pure L4 | `MC:4` | Full | **90.0%** `C15` (`27-3-0`) | — | — | — | `#1` Pure `MC L4` in Full-Set `Core-15` ceiling audit |
| 29 | MC L4: Nuclear Plant, Infiltrator & Virus | Pure L4 | `MC:4` | Full | **76.7%** `C15` | — | — | — | Attritional `MC L4` (`Infiltrator` + `Oblivion Virus` + `Nuclear Plant`) |
| 30 | RA L4: Necronomicon, Desecrated Grounds & King | Pure L4 | `RA:4` | Full | `26.7%` `C15` | `46.2%` R1 lab playWR | — | — | Attrition/control Pure `RA L4` |
| 31 | RA L4: Wandering Spirit, Mausoleum & Master Animator | Pure L4 | `RA:4` | Full | Verified `C16` lab | — | — | — | `RA022 Wandering Spirit` (`DUR 3` slot-donation cantrip) showcase |
| 32 | GH L4: Consumption Cube, Violent Bunker & Raptortoise | Pure L4 | `GH:4` | Full | Verified GH Lab v2 | — | — | — | Proactive `0`-cost `AR` LR0 attackers + unexhausted `Consumption Cube` |
| 33 | GH L4: Rotting Refuse Creature Launcher & Fungus | Pure L4 | `GH:4` | Full | Verified GH Lab v2 | — | — | — | `Creature Launcher` + `0/6 Rotting Refuse` (`8 DMG` shot) combo shell |
| 34 | GH L4: Pure Cacupine, Queen Beever & Researcher Apex | Pure L4 | `GH:4` | Full | **46.7%** `C15` (`38.3%` R1) | — | — | — | Tied `#1` Pure `GH L4` (`100%` mono-GH card pool) |
| 35 | GH L4: Gene Converter Zero-Cost LR0 Swarm | Pure L4 | `GH:4` | Full | `31.7%` `C15` | — | — | — | `+17.4pp` over retired 6-card `Gene Converter Heaven` (`14.3% → 31.7%`) |
| 36 | CN L4: Phoenix, Shooting Star & Chronomancer | Pure L4 | `CN:4` | Full | **50.0%** `C15` | — | — | — | `Chronite Capsule -> Shooting Star` & immortal `Chronite Phoenix` |
| 37 | CN L4: Ancient Watcher, Chosen Chronite & Purge | Pure L4 | `CN:4` | Full | Verified `CN` Lab | — | — | — | Direct-Future `Ancient Watcher` + `Time Keeper -> Chosen Chronite` |
| 38 | CN L4: Chronite Prism, Extend, Expand & Shooting Star | Pure L4 | `CN:4` | Full | **58.3%** `C15` | — | — | — | **`3-1` vs `#1 Even Kingdom`**; strongest Pure `CN L4` storm build |
| 39 | Hybrid SR2/AR2: Maneater, Enforcer, Wraith & Conjure | Hybrid L2+ | `SR:2, AR:2` | **Wave 1** | **72.5%** `C15` (`63.3%` S-B) | `72.4%` pre-patch W1 | **64.0%** (`64-36-0`) | `9.5` | `#6` in Wave-1 matrix (`64% P1 / 64% P2` zero seat skew) |
| 40 | Hybrid SR3/KG1: Palisade, Mana Battery, Wraith & Spells | Hybrid L2+ | `SR:3, KG:1` | **Wave 1** | **56.7%** `C15` | `55.3%` 20-deck W1 | **42.0%** (`42-58-0`) | `8.8` | Defensive `Palisade` + `SR3` MP-recursion control |
| 41 | Hybrid KG3/SR1: Wave 1 Noble, Cavalry & Deconstructor | Hybrid L2+ | `KG:3, SR:1` | **Wave 1** | — | `52.6%` pre-patch W1 | **27.0%** (`27-73-0`) | `7.5` | `39.5%` in 20-deck post-patch W1; proactive `Noble` + `Deconstructor` |
| 42 | Hybrid AR2/KG2: Wave 1 Crossbowman, Wizard, Maneater & Champ | Hybrid L2+ | `AR:2, KG:2` | **Wave 1** | — | `35.7%` (`5-9`) W1-T7 | **27.0%** (`27-73-0`) | `7.0` | `+15.2pp` over R1 `Keep/Vanilla` build; `2-0` vs `#10 SR2/KG2`, `1-1` vs `#18,#2,#21` |
| 43 | Hybrid AR3/SR1: Wave 1 Solo Champion, Maneater & Deconstructor | Hybrid L2+ | `AR:3, SR:1` | **Wave 1** | — | `42.9%` (`6-8`) W1-T7 | **43.0%** (`43-57-0`) | `7.9` | `51.3%` pre-patch W1; `1-1` vs `#17 Even KG`, `2-0` vs `#9` & `#10` in W1-T7 |
| 44 | Hybrid KG2/MC2: Keep & Firewall Drone Foundry | Hybrid L2+ | `MC:2, KG:2` | Full | Verified Pair Lab | — | — | — | `Keep` turns Drones into `3/1`s + `Firewall` thorns |
| 45 | Hybrid KG2/RA2: Living Knights, Animated Wizard & King | Hybrid L2+ | `KG:2, RA:2` | Full | Verified `C16` Pair Lab | — | — | — | `KG/RA` dual-faction representative (`Living` Knights/Wizards + `Embalmed King`) |
| 46 | Hybrid GH2/KG2: Crossbowman, Sapper & Fungus Hunters | Hybrid L2+ | `KG:2, GH:2` | Full | `42.5%` `C15` | — | — | — | Ranged anti-building snipers behind `0/6 Rotting Refuse` & `Raptortoise` |
| 47 | Hybrid GH3/KG1: Queen Beever, Palisade & Royal Fungus | Hybrid L2+ | `GH:3, KG:1` | Full | `35.8%` `C15` | `34.4%` Top-8 | — | — | `Palisade` Shelters `Queen Beever` Husk engine |
| 48 | Hybrid KG2/CN2: Tax Collector & Flatten Snipers | Hybrid L2+ | `KG:2, CN:2` | Full | **76.8%** `C15` *(family)* | — | — | `7.0` | `Future Flatten` (`1 HP`) + Kingdom ranged pingers (`7-1` vs `#1 Even KG` in `C15`) |
| 49 | Hybrid SR2/MC2: Collector, Zapper, Deconstructor & Conjure | Hybrid L2+ | `MC:2, SR:2` | Full | **85.0%** `C15` (`83.3%` S-B) | **75.0%** Top-8 | — | — | Top-tier No-Zal hybrid (runs `0` `Drone Cannon` / `Defender`) |
| 50 | Hybrid SR2/RA2: Living Sorcerers & Animated Repeater | Hybrid L2+ | `SR:2, RA:2` | Full | — | **81.3%** Launch Pool A | — | — | `Animated Foundation` free-reanimates `2-HP` `Repeater` + `Living` Sorcerers |
| 51 | Hybrid SR2/GH2: Wraith, Bunker & Cube Splice | Hybrid L2+ | `SR:2, GH:2` | Full | — | `45.5%` R1 lab playWR | — | — | `Starved Wraith` + `Whirling Golem` + `Consumption Cube` midrange |
| 52 | Hybrid GH3/SR1: 3-Starter Amorphous Mass, Beever & Lifeform | Hybrid L2+ | `GH:3, SR:1` | Full | **50.8%** `C15` | `45.8%` Suite B | — | — | Wins >50% vs `Core-15` with only 3 zero-cost starter bodies |
| 53 | Hybrid MC2/AR2: Striker Overkill & Combo Pit | Hybrid L2+ | `MC:2, AR:2` | Full | Verified Pair Lab | — | — | — | `Combo Partner` (`+2 ATK`) + `Striker` overkill trample |
| 54 | Hybrid MC2/GH2: Armored Raptortoise, Collector, Zapper & Fungus | Hybrid L2+ | `MC:2, GH:2` | Full | **84.4%** vs `C16` (`27-5`) | — | — | — | `+9.4%` post-Gameplan AI (`75.0% → 84.4%` vs `Core-16`, `7`-card No-Zal) |
| 55 | Hybrid MC2/CN2: Future Flatten, Striker Overkill & Zapper | Hybrid L2+ | `MC:2, CN:2` | Full | **90.6%** vs `C16` (`29-3`) | — | — | `6.5` | Highest non-Zal `Core-16` Gauntlet scorer (`Future Flatten` + `Striker` overkill) |
| 56 | Hybrid RA2/AR2: Living Pit & 4x Comeback Champ | Hybrid L2+ | `RA:2, AR:2` | Full | Verified Pair Lab v2 | — | — | — | `Living` Arena fighters + `Embalmed King` Bury-cheat on `Comeback Champ` |
| 57 | Hybrid AR3/RA1: Tired Tribal Beverage Distributor & Fighter | Hybrid L2+ | `AR:3, RA:1` | Full | **58.3%** `C15` | `46.9%` Top-8 | — | `12.7` | 8x `'Tired'` tribal engine (`Tired Combatant` + `Tired Mason` + `Beverage Distributor`) |
| 58 | Hybrid GH3/RA1: Sacrificial Soul, 1-HP Slimalgae & Lifeform | Hybrid L2+ | `GH:3, RA:1` | Full | `42.5%` `C15` | — | — | — | `Sacrificial Soul` cheats `1-HP` `Slimalgae` & `Ultimate Lifeform` from discard |
| 59 | Hybrid RA2/CN2: Living Chronites, Looper & Phantom Estate | Hybrid L2+ | `CN:2, RA:2` | Full | Verified `C16` Pair Lab | — | — | — | `RA/CN` dual-faction representative (`Living` Chronites + free `Looper` recursion) |
| 60 | Hybrid GH2/AR2: Gene Vault, Comeback Champ, Maneater & Jelleagle | Hybrid L2+ | `GH:2, AR:2` | Full | `41.7%` `C15` | — | — | — | `Gene Vault` cheats `6/3 Comeback Champ` via `A3` without spending Cheers |
| 61 | Hybrid CN2/GH2: Future Flatten & Bio-Collector | Hybrid L2+ | `CN:2, GH:2` | Full | Verified Pair Lab | — | — | — | `Future Flatten` (`1 HP`) guarantees `Gene Collector` / `Fungus` battle Absorbs |
| 62 | Zal Core: Pure 0-Loyalty Monolith & 4x Watchtower | Zal & +Zal | `0-Loy + Zal` | Full | Verified Zal Lab v2 | — | — | — | `4x Zal Watchtower` (`2 DMG`/End at `0` factions) + `0`-cost `Chimera` & `Monolith` |
| 63 | Zal Core: Pure 0-Loyalty Zal Arena & Monument Burn | Zal & +Zal | `0-Loy + Zal` | Full | Verified Zal Lab v2 | — | — | — | `Zal Arena` forced duels + `4x Zal Monument` & `4x Watchtower` burn |
| 64 | Zal Core + RA2: Undying Living Zal Swarm | Zal & +Zal | `RA:2 + Zal` | Full | Verified Zal Lab | — | — | — | `7`-card start (`T=1`); `RAR01 [L2]` grants `Living` to all Zal minions |
| 65 | Zal Core + KG1/GH1: Repurposer Sympathizer Tempo | Zal & +Zal | `KG:1, GH:1 +Z` | Full | Verified Zal Lab | — | — | — | `Crazed Repurposer` consumes `Failed Merge` Husks to erase `T=2` Zal Tax |
| 66 | Hybrid CN2/KG2 (+Zal): Past-Row 3/3 Effect-Immune Chimera Sniper | Zal & +Zal | `CN:2, KG:2 +Z` | Full | **80.0%** `C15` | **65.6%** Top-8 | — | — | `3/3` effect-immune `Chimera` parked in `Past` snipes safely via `CNR01 [L2] C (Use)` |
| 67 | Hybrid CN2/SR2 (+Zal): SR2 Tutor Zal Merchant & Future Obliterator | Zal & +Zal | `SR:2, CN:2 +Z` | Full | **80.0%** `C15` | **62.5%** Top-8 | — | — | **`>= 50%` vs all 8 Top-8 Gauntlet decks** (`SR2` tutors `Zal Merchant`) |
| 68 | Hybrid RA2/MC2 (+Zal): Living Zapper, Embalmed King & Immortal Chimera | Zal & +Zal | `MC:2, RA:2 +Z` | Full | **73.3%** `C15` | `43.8%` Top-8 | — | — | `Sacrificial Soul` & `Phantom Estate` loop `1/1`-in-discard `Experiment: Chimera` |
| 69 | Hybrid SR2/KG2 (+Zal): SR2 Tutor Monolith, Wizard Cross-Pay & Chimera | Zal & +Zal | `SR:2, KG:2 +Z` | Full | **70.0%** `C15` | — | — | — | **`3-1` vs `#4 Full Machines`** (`SR2` tutors `Zal Monolith` `-1 ATK` Front aura) |
| 70 | Machines L3 (+Zal): Subjugate, Monolith, Manipulate & Chimera | Zal & +Zal | `MC:3 + Zal` | Full | **83.3%** `C15` | **71.9%** Top-8 | — | — | **`4-0` vs `#4 Full Machines`**, **`3-1` vs `#1 Even KG`** (`7`-card start `MC3 + Zal`) |
| 71 | Arena L3 (+Zal): Connected Combatant & Organizer Free Mirror | Zal & +Zal | `AR:3 + Zal` | Full | `40.0%` `C15` | — | — | — | `Organizer` tutors & `Connected Combatant` free-plays `Experiment: Mirror` |
| 72 | Sorcerers L3 (+Zal): 0-Cost Purity, Acquire MP-Thief & Wraith | Zal & +Zal | `SR:3 + Zal` | Full | **28.1%** vs `C16` (`9-23`) | — | — | — | **`2.25x`** post-Gameplan jump (`12.5% → 28.1%` vs `Core-16`); replaces `1.8%` legacy list |
| 73 | Zal Void #1: 0-Loyalty Purity Free 2/2 Void-Token Blitz | Void / Purity | `0-Loy + Zal` | Full | **46.7%** `C15` | — | — | — | Active `Purity` deploys `12` deliberate `L3/L4` Void Cards as free `2/2`s |
| 74 | Zal Void #2: KG3 Noble + Purity + Keep Void Storm | Void / Purity | `KG:3 + Zal` | Full | Verified Purity Lab v2 | — | — | — | `Noble -> Keep` turns `13` free `1/1` `Purity` Void tokens into `3/1` Draw-1 cantrips |
| 75 | Zal Void #3: 1/1 MC1/SR1 Purity (Hand) & 4/4 Chimera | Void / Purity | `MC:1, SR:1 +Z` | Full | **46.7%** `C15` | — | — | — | `MC1` (`+2M` GS) + `SR1` keeps `Purity`/`Chimera` at `1` discard while unlocking `4` factions |
| 76 | Zal Void #4: 1/1/1/1 Rainbow Purity (Hand) & 4/4 Chimera | Void / Purity | `KG1/SR1/MC1/CN1` | Full | **66.7%** `C15` | `40.6%` Top-8 | — | — | `4`-faction L1 rainbow + `Purity (Hand)` unlocking splashed `RA1` + `4/4 Chimera` |
| 77 | Wacky #1: All-L1 Rainbow (KG1/MC1/AR1/CN1) + Sympathizer | Wacky / Rogue | `MC1/KG1/CN1/AR1` | Full | Verified Wacky Lab v2 | — | — | — | `+2M` GS -> Turn-1 `Command Expansion`/`Recycler` + `0`-cost `3/1` `Zal Sympathizer` |
| 78 | Wacky #2: Single-Faction KG4 with 23 Off-Faction LR0 Cards | Wacky / Rogue | `KG:4` | Full | Verified Wacky Lab v2 | — | — | — | `23` off-faction `LR0` cards across `5` undeclared factions + `Noble -> Keep` |
| 79 | Wacky #3: Void Anchor & Mana Destruction Mill-Lock | Wacky / Rogue | `SR:3, CN:1` | Full | Verified Wacky Lab v2 | — | — | — | Dedicated `Void Anchor` Oblivion-exile + `Mana Destruction` 5-card mill wincon |
| 80 | Wacky #4: Zero-Attack Firewall, Infiltrator & Cannon Fortress | Wacky / Rogue | `MC:3, KG:1` | Full | Verified Wacky Lab | — | — | — | Pacifist thorns/burn fortress (`Firewall` + `Palisade` + `Infiltrator` + `Cannon`) |
| 81 | Wacky #5: 0-Loyalty Zal Merchant Free L0-Titans & 4/4 Chimera | Wacky / Rogue | `0-Loy + Zal` | Full | **46.7%** `C15` | — | — | — | `Zal Merchant` (`-1` avg cost) cheats `B1` `2/5 Lonely Visage` & `A1` `0/6 Refuse` for `0` |
| 82 | Wacky #6: 0-Loyalty Zomblight Gene & Free Mirror Recursion | Wacky / Rogue | `0-Loy + Zal` | Full | `40.0%` `C15` | — | — | — | `0`-cost `Chimera` unlocks `GHR01` so `Zomblight` Gene free-recurs `Experiment: Mirror` |
| 83 | AR L4: Mono-Arena Taunting, Tag Partner, Solo Champ & Encore | Pure L4 | `AR:4` | **Wave 1** | — | `35.7%` (`5-9`) W1-T7 | **21.0%** (`21-79-0`) | `8.1` | Bundled home for `AR001 Taunting Combatant` (`33.3%` CastWR); `1-1` vs `#18`, `2-0` vs `#39` |
| 84 | AR L4: Wave 1 LR0 Proactive Dino, Barricade & Grappler | Pure L4 | `AR:4` | **Wave 1** | — | `50.0%` (`8-8`) vs `#17` | **46.0%** (`46-51-3`) | `11.4` | `9-7` (`56.3%`) vs `#2 15-Spell` in 16g H2H; dynamic `KGR01 [L0]` `Barricade` into `Dino` |
| 85 | AR L4: Wave 1 LR0 Anti-Kingdom Vanguard, Eager & Shotter | Pure L4 | `AR:4` | **Wave 1** | — | `50.0%` (`8-8`) vs `#17` | **61.0%** (`61-39-0`) | `8.7` | `#8` in Wave 1; `2-2` vs `#17` & `#18` (`11-5` [`68.8%`] vs `#2` in 16g H2H), `4-0` vs `#10` |
| 86 | AR L4: Wave 1 LR0 Control Brawl (Barricade, Shotter & Grappler) | Pure L4 | `AR:4` | **Wave 1** | — | **50.0%** (`7-7`) W1-T7 | **63.0%** (`63-33-4`) | `11.5` | `#7` in Wave 1 (`#1` Pure `AR L4`); `4-0` sweep vs `#9 Agro AR3/KG1` |
| 87 | Hybrid AR3/KG1: Wave 1 Palisade Shelter, Beverage & Legends | Hybrid L2+ | `AR:3, KG:1` | **Wave 1** | — | **57.1%** (`8-6`) W1-T7 | **81.0%** (`81-17-2`) | `11.4` | **`#3` overall in Wave 1**; `4-0` vs `#9`, `3-1` vs `#2` & `#21` |
| 88 | Hybrid AR3/SR1: Wave 1 Deconstructor, Siphon, Shotter & Clowns | Hybrid L2+ | `AR:3, SR:1` | **Wave 1** | — | `35.7%` (`5-9`) W1-T7 | **71.0%** (`71-29-0`) | `8.8` | **`#4` overall in Wave 1**; **only W1 deck `3-1` (`75%`) vs `#17 Even Kingdom`** |
| 89 | Arena L4 (+Zal): Watchtower, Teleporter & 0-Cost Chimera | Zal & +Zal | `AR:4 + Zal` | Full | **50.0%** vs `C16` (`7-7`) | Ties `#9` vs `C16`! | — | — | `2-0` vs `#13 RA2/MC2` & `#16 Zal Void`, `1-1` vs `#1 Even KG` & `#14 GH2/MC2+Z` |
