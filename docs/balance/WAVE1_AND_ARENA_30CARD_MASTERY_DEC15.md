# Wave-1 (`KG · SR · AR`) Balance & 30-Card Arena Mastery Report (`Dec 15, 2026`)

## 1. Executive Summary & Methodology

Following the `Dec 14` Wave-1 Soft-Launch audit, designer **Alex** approved two foundational directives for Ring 1 (`PUBLIC_BETA_FORMAT = 'wave1'`, `Kingdom · Sorcerers · Arena`, `90` playable cards):
1. **Sorcerers 7-Card Wave-1 Patch + `#3 Arena Ramp` Legality Fix (`ec7a1e3`):** Shipped exact approved tweaks to `SR007 Immortal Construct` (`1MP` `0/3`, keeping `X+1`), `SR009 Dispel` (`Drain 4`), `SR014 Implode` (`1MP`, `(Hand)` `<=4 HP`, keeping `Drain 5`), `SR021 Repeater` (`2MP` `-/3`), `SR022 Reckless Caster` (`1/3`), `SR023 Reforger` (`Drain 1`), and `SR028 Reconstitute` (`E: Drain 2`), plus `1x GH029 → 1x AR030` in `#3 Arena Ramp` so the flagship ramp list is 100% Wave-1 legal.
2. **Zero-Buff Arena Mastery Hypothesis (`1a / 1b / 1c` → `23c7c59`):** Before mutating a single Arena card in `src/data/raw/seedTabs.json`, test how far **AI tactical mastery** (Track 1's 3.5-iteration `Arena Bot Mastery` overhaul, merged on `main` @ `23c7c59`) combined with **disciplined 40-card deck engineering** across Pure Mono-`AR4`, Wave-1 `AR4 + LR0` splashes, Full-Set `AR4 + LR0 / Zal`, and `AR`-core hybrids (`Scopes A–E`) can elevate all `30` Arena cards (`AR001`–`AR030`).

### Headline Outcomes Across `2,900+` Paired Simulation Games
- **Zero Arena Card Buffs Needed for Wave 1:** With **zero** `AR###` stat or cost changes, untouched `#3 Arena Ramp` surged **`+27.9` percentage points** across the full Wave-1 symmetric matrix (**`17.1% → 45.0%`**, splitting `2–2` with `#17 Wave 1 Even Kingdom` and beating `#21 Construct SR4` `3–1`), while optimized Pure Mono-`AR4` (`#26 Double-Dino, Showoff & Halftime`) crossed above `50%` across the entire 26-deck Wave-1 metagame (**`21.1% → 53.0%`** overall; **`57.1%` [`8–6`]** vs the Wave-1 Top-7 Gauntlet).
- **Alex's `LR0` Cross-Faction Design Thesis (`1c`) Mathematically Vindicated:** Splashing Wave-1's 5 legal `{KG, SR}` `LR0` minions (`KG030 Peasant`, `KG027 Militia`, `KG014 Barricade`, `SR030 Inept Follower`, `SR001 Assistant`) into `Arena L4` dynamically unlocks `KGR01 [L0]` (`LV1 → LV2 → LV3` for `0` Crowd), bypasses Arena's `3-card` Front cap (`ARR01 [L1]` caps only *Arena* cards in Front), and feeds `Cheers`/`Boos` on death (`ARR01 [L2]`). As a result, `Pure AR4 + LR0` lists (`#86` at **`63.0%`**, `#85` at **`61.0%`**, `#84` at **`46.0%`**) beat `Pure Mono-AR4` **`48–9–3` (`80.0%`)** and nearly tripled Pure Arena's win rate vs `Pure KG L4` (**`13.3% → 36.1%`**, with `#85` splitting **`2–2` [`50%`] vs both `#17 Even Kingdom` and `#18 Noble Cavalry`**).
- **`Arena`-Core Hybrids Claim `#3`, `#4`, `#5`, and `#6` Overall in Wave 1:** `#87 Hybrid AR3/KG1 (Palisade Shelter, Beverage & Legends)` took **`#3` overall (`81.0%`, `81–17–2`)**, and `#88 Hybrid AR3/SR1 (Deconstructor, Siphon, Shotter & Clowns)` took **`#4` overall (`71.0%`, `71–29–0`)** — becoming the **only deck in Wave 1 with a winning H2H record (`3–1`, `75%`) against `#17 Wave 1 Even Kingdom`**.
- **Healthy 3-Faction Wave-1 Ecosystem (`KG > AR > SR` with Cross-Counterplay):** Once Arena woke up, Sorcerers naturally settled from their post-`ec7a1e3` `67.1%` peak into a healthy **`49.0%–51.0%`** equilibrium (`#21 Construct` `51.0%`, `#24 Reforger/Reset` `50.0%`, `#2 15-Spell` `49.0%`, `#10 SR2/KG2` `49.0%`) because **Pure Arena L4 beats Pure Sorcerers L4 `104–87–1` (`54.2%`)** and **AR-Core Hybrids beat Pure Sorcerers L4 `94–50–0` (`65.3%`)**.
- **`100%` (`30 / 30`) Arena Card Coverage Across `89` Zero-Duplicate Bundled Decks:** Upgraded `#26`, `#27`, and `#42` in-place and appended `#83`–`#89` (`82 → 89` total decks; `19 → 26` strictly Wave-1-legal decks; `21/21` non-Zal dual-faction pairs intact; `30/30` Arena cards bundled, including previously unbundled `AR001 Taunting Combatant` posting **`33.3%` CastWR**).

---

## 2. Definitive Post-`23c7c59` Wave-1 `26`-Deck Symmetric Matrix (`1,300` Games)

- **Configuration:** `champion` (`data/ai/champion.json`) mirror on `main` @ `23c7c59`, `26` strictly Wave-1-legal bundled decks (`325` unordered pairs × `4` seat-swapped matched-seed games/pair = `1,300` games, `maxTurns = 40`).
- **Seat Split & Draw Health:** `P1 = 716` (**`55.1%`**) · `P2 = 576` (**`44.3%`**) · `Draws = 8` (**`0.6%`** — `6` `TURN_CAP`, `2` `ACTION_CAP`, `1,292` clean `GAME_OVER` finishes).
- **Turn Clock:** `p25 = 6` · **`median = 8`** · **`mean = 9.25`** · `p75 = 11` turns (squarely inside Alex's `7–10T` digital midrange target).

### 2.1 Full `26`-Deck Wave-1 Standings (`100` Games / Deck)

| Rank | Row | Loyalty | Deck Name | W-L-D | Win % | P1 / P2 % | AvgT | `ec7a1e3` (20-Deck) Baseline |
|---:|---:|:---|:---|:---:|---:|:---:|---:|:---|
| 1 | `#17` | `KG:4` | KG L4: Wave 1 Even Kingdom (Palisade Launch Legal) | `85-15-0` | **85.0%** | `88% / 82%` | `10.1` | `86.8%` (`66-10-0`) |
| 2 | `#18` | `KG:4` | KG L4: Noble Cavalry & Ramp | `82-18-0` | **82.0%** | `86% / 78%` | `10.0` | `82.9%` (`63-13-0`) |
| 3 | `#87` | `AR:3/KG:1` | **Hybrid AR3/KG1: Wave 1 Palisade Shelter, Beverage & Legends** *(New `D1`)* | `81-17-2` | **81.0%** | `84% / 78%` | `11.4` | *New in Round 3* |
| 4 | `#88` | `AR:3/SR:1` | **Hybrid AR3/SR1: Wave 1 Deconstructor, Siphon, Shotter & Clowns** *(New `D3`)* | `71-29-0` | **71.0%** | `80% / 62%` | `8.8` | *New in Round 3 (`3-1` vs `#17`!)* |
| 5 | `#9` | `AR:3/KG:1` | Agro Arena Kingdom | `70-30-0` | **70.0%** | `82% / 58%` | `8.4` | `73.7%` (`56-20-0`) |
| 6 | `#39` | `SR:2/AR:2` | Hybrid SR2/AR2: Maneater, Enforcer, Wraith & Conjure | `64-36-0` | **64.0%** | `64% / 64%` | `9.5` | `73.7%` (`56-20-0`) |
| 7 | `#86` | `AR:4` | **AR L4: Wave 1 LR0 Control Brawl (Barricade, Shotter & Grappler)** *(New `B4`)* | `63-33-4` | **63.0%** | `66% / 60%` | `11.5` | *New in Round 3 (`AR4 + LR0`)* |
| 8 | `#85` | `AR:4` | **AR L4: Wave 1 LR0 Anti-Kingdom Vanguard, Eager & Shotter** *(New `E6`)* | `61-39-0` | **61.0%** | `64% / 58%` | `8.7` | *New in Round 3 (`2-2` vs `#17` & `#18`)* |
| 9 | `#26` | `AR:4` | **AR L4: Mono-Arena Double-Dino, Showoff & Halftime** *(Upgraded `A2`)* | `53-43-4` | **53.0%** | `58% / 48%` | `11.3` | `21.1%` (`16-55-5`, **`+31.9pp`**) |
| 10 | `#21` | `SR:4` | SR L4: Construct & Whirling Artillery | `51-49-0` | **51.0%** | `64% / 38%` | `9.3` | `67.1%` (`51-25-0`) |
| 11 | `#24` | `SR:4` | SR L4: Reforger, Reset, Puppeted Golem & Mana Leech | `50-50-0` | **50.0%** | `58% / 42%` | `10.0` | `51.3%` (`39-35-2`) |
| 12 | `#2` | `SR:4` | SR L4: 15-Spell Overload, Siphon, Wraith & Construct | `49-51-0` | **49.0%** | `56% / 42%` | `8.6` | `67.1%` (`51-25-0`) |
| 13 | `#10` | `SR:2/KG:2` | Hybrid SR2/KG2: Fireball, Mage, Crossbowman & Conjure | `49-51-0` | **49.0%** | `58% / 40%` | `7.8` | `57.9%` (`44-32-0`) |
| 14 | `#19` | `KG:4` | KG L4: Keep Vanilla Cantrip Legion | `47-51-2` | **47.0%** | `56% / 38%` | `11.9` | `53.9%` (`41-30-5`) |
| 15 | `#84` | `AR:4` | **AR L4: Wave 1 LR0 Proactive Dino, Barricade & Grappler** *(New `E4`)* | `46-51-3` | **46.0%** | `50% / 42%` | `11.4` | *New in Round 3 (`AR4 + LR0`)* |
| 16 | `#3` | `AR:4` | **Arena Ramp** *(Untouched list from `ec7a1e3`!)* | `45-55-0` | **45.0%** | `52% / 38%` | `8.8` | `17.1%` (`13-61-2`, **`+27.9pp`**) |
| 17 | `#43` | `AR:3/SR:1` | Hybrid AR3/SR1: Wave 1 Solo Champion, Maneater & Deconstructor | `43-57-0` | **43.0%** | `48% / 38%` | `7.9` | `42.1%` (`32-44-0`) |
| 18 | `#40` | `SR:3/KG:1` | Hybrid SR3/KG1: Palisade, Mana Battery, Wraith & Spells | `42-58-0` | **42.0%** | `56% / 28%` | `8.8` | `55.3%` (`42-34-0`) |
| 19 | `#22` | `SR:4` | SR L4: Implode, Enforcer & Wraith Control | `40-60-0` | **40.0%** | `46% / 34%` | `9.0` | `59.2%` (`45-31-0`) |
| 20 | `#20` | `SR:4` | Minion Sorcs | `39-61-0` | **39.0%** | `46% / 32%` | `9.3` | `56.6%` (`43-33-0`) |
| 21 | `#27` | `AR:4` | **AR L4: Beverage Distributor, Comeback Champ & Fan Favorite** *(Upgraded `A3`)* | `38-62-0` | **38.0%** | `42% / 34%` | `8.7` | `22.4%` (`17-59-0`, **`+15.6pp`**) |
| 22 | `#41` | `KG:3/SR:1` | Hybrid KG3/SR1: Wave 1 Noble, Cavalry & Deconstructor | `27-73-0` | **27.0%** | `30% / 24%` | `7.5` | `39.5%` (`30-46-0`) |
| 23 | `#42` | `AR:2/KG:2` | **Hybrid AR2/KG2: Wave 1 Crossbowman, Wizard, Maneater & Champ** *(Upgraded `D2`)* | `27-73-0` | **27.0%** | `26% / 28%` | `7.0` | `11.8%` (`9-67-0`, **`+15.2pp`**) |
| 24 | `#23` | `SR:4` | SR L4: Enshroud, Reconstitute, Overload & Construct Scale | `24-75-1` | **24.0%** | `28% / 20%` | `8.3` | `26.3%` (`20-56-0`) |
| 25 | `#25` | `AR:4` | AR L4: Solo Champion, Give Prize & Encore | `24-76-0` | **24.0%** | `22% / 26%` | `8.3` | `25.0%` (`19-57-0`) |
| 26 | `#83` | `AR:4` | **AR L4: Mono-Arena Taunting, Tag Partner, Solo Champ & Encore** *(New `A4`)* | `21-79-0` | **21.0%** | `22% / 20%` | `8.1` | *New (`AR001` showcase)* |

### 2.2 Wave-1 Archetype Family Triangle & Pillar H2H Matrix

| Row Family \ Opponent Family | Pure `KG L4` (`3`) | Pure `SR L4` (`6`) | Pure Mono-`AR4` (`5`) | Pure `AR4 + LR0` (`3`) | `AR`-Core Hybrids (`6`) | `KG/SR` Hybrids (`3`) |
|:---|:---:|:---:|:---:|:---:|:---:|:---:|
| **Pure `KG L4` (`#17,#18,#19`)** | — | `60-12-0` (**83.3%**) | `51-8-1` (**85.0%**) | `22-13-1` (**61.1%**) | `41-31-0` (**56.9%**) | `28-8-0` (**77.8%**) |
| **Pure `SR L4` (`#2,#20–#24`)** | `12-60-0` (16.7%) | — | `54-66-0` (45.0%) | `33-38-1` (45.8%) | `50-94-0` (34.7%) | `44-28-0` (**61.1%**) |
| **Pure Mono-`AR4` (`#3,#25–#27,#83`)** | `8-51-1` (13.3%) | `66-54-0` (**55.0%**) | — | `9-48-3` (15.0%) | `35-85-0` (29.2%) | `23-37-0` (38.3%) |
| **Pure `AR4 + LR0` (`#84,#85,#86`)** | `13-22-1` (**36.1%**) | `38-33-1` (**52.8%**) | `48-9-3` (**80.0%**) | — | `33-37-2` (45.8%) | `26-10-0` (**72.2%**) |
| **`AR`-Core Hybrids (`#9,#39,#42,#43,#87,#88`)** | `31-41-0` (**43.1%**) | `94-50-0` (**65.3%**) | `85-35-0` (**70.8%**) | `37-33-2` (**51.4%**) | — | `49-23-0` (**68.1%**) |
| **`KG/SR` Hybrids (`#10,#40,#41`)** | `8-28-0` (22.2%) | `28-44-0` (38.9%) | `37-23-0` (**61.7%**) | `10-26-0` (27.8%) | `23-49-0` (31.9%) | — |

**Key H2H Highlights (`4`-Game Symmetric Series in Full Matrix):**
- **`#88 Hybrid AR3/SR1` (`71.0%`)** defeats **`#17 Even Kingdom` `3–1`**, splits **`2–2` with `#18 Noble Cavalry`**, beats **`#9 Agro Arena Kingdom` `3–1`**, beats **`#21 Construct SR4` `3–1`**, splits **`2–2` with `#2 15-Spell SR4`**, and sweeps **`#10 SR2/KG2` `4–0`**.
- **`#85 AR L4 + LR0 Anti-Kingdom Vanguard` (`61.0%`)** splits **`2–2` with `#17 Even Kingdom`**, splits **`2–2` with `#18 Noble Cavalry`**, splits **`2–2` with `#2 15-Spell SR4`**, and sweeps **`#10 SR2/KG2` `4–0`** (and posted **`8–8` [`50.0%`] vs `#17 Even Kingdom`** + **`11–5` [`68.8%`] vs `#2 15-Spell SR4`** in extended `16`-game validation).
- **`#3 Arena Ramp` (`45.0%`, zero Arena card changes)** splits **`2–2` with `#17 Even Kingdom`**, splits **`2–2` with `#2 15-Spell SR4`**, and beats **`#21 Construct SR4` `3–1`**.
- **`#26 Mono-AR4 Double-Dino` (`53.0%`)** beats **`#2 15-Spell SR4` `3–1`**, sweeps **`#10 SR2/KG2` `4–0`**, and splits **`2–2` with `#9 Agro Arena Kingdom`**.
- **`#27 Mono-AR4 Beverage/Champ/Favorite` (`38.0%`)** beats both **`#2 15-Spell SR4` `3–1`** and **`#21 Construct SR4` `3–1`** (`75%` vs top Pure Sorcerers).

---

## 3. Round 1 (`ec7a1e3`) → Round 2 (`77889aa`) → Round 3 (`23c7c59`) Arena Lab Progression

Across `3` paired `406`-game runs (`1,218` `Scope A–D` games + `384` `Scope E` games) using identical matched seeds against the **Wave-1 Top-7 Gauntlet** (`#17, #18, #2, #21, #10, #9, #39`, `14` games/deck) and **Full-Set `Core-16` Sanity Gauntlet** (`#1, #4, #2, #14, #13, #12, #16`, `14` games/deck):

| Scope / Bundled Row | Archetype | Suite | R1 (`ec7a1e3`) | R2 (`77889aa`) | R3 (`23c7c59`) | Key R3 Milestones |
|:---|:---|:---:|---:|---:|---:|:---|
| `#3` (`CSV_PURE_AR4`) | `Arena Ramp` *(untouched list)* | W1 Top-7 | `14.3%` (`2-12`) | `21.4%` (`3-11`) | **28.6%** (`4-10`) | `1-1` vs `#17`, `#2`, `#21`, `#10` (`45.0%` in full W1) |
| `#25` (`CSV_PURE_AR4`) | `Solo Champion, Give Prize & Encore` | W1 Top-7 | `7.1%` (`1-13`) | `21.4%` (`3-11`) | **28.6%** (`4-10`) | **4x** R1 WR; `2-0` vs `#39`, `1-1` vs `#2` & `#21` |
| `A2` → **`#26`** (`Mono-AR4`) | `Double-Dino, Showoff & Halftime` | W1 Top-7 | `7.1%` (`1-13`) | `14.3%` (`2-12`) | **57.1%** (`8-6`) | **`8x` R1 WR!** `2-0` vs `#2` & `#39`; `1-1` vs `#17,#9,#10,#21` |
| `A3` → **`#27`** (`Mono-AR4`) | `Beverage, Comeback Champ & Favorite` | W1 Top-7 | `0.0%` (`0-14`) | `35.7%` (`5-9`) | **35.7%** (`5-9`) | `2-0` vs `#2 15-Spell`, `1-1` vs `#21,#10,#39` |
| `A4` → **`#83`** (`Mono-AR4`) | `Taunting, Tag, Solo Champ & Encore` | W1 Top-7 | `0.0%` (`0-14`) | `14.3%` (`2-12`) | **35.7%** (`5-9`) | `1-1` vs `#18 Noble`, `2-0` vs `#39`, `AR001` `33.3%` WR |
| `B1` (`W1 AR4 + LR0`) | `Free LV1-2 Vanguard, Clowns & Shotter` | Core-16 | `28.6%` (`4-10`) | `35.7%` (`5-9`) | **35.7%** (`5-9`) | `2-0` vs `#14 GH2/MC2+Z`, `1-1` vs `#1 Even KG`, `#2`, `#16` |
| `B2` (`W1 AR4 + LR0`) | `Peasant→Militia→Barricade Dino Ramp` | W1 Top-7 | `7.1%` (`1-13`) | `7.1%` (`1-13`) | **28.6%** (`4-10`) | **4x** R1 WR; `1-1` vs `#17 Even KG`, `2-0` vs `#2` |
| `B3` (`W1 AR4 + LR0`) | `Assistant Cantrip, Militia & Champ` | W1 Top-7 | `14.3%` (`2-12`) | `21.4%` (`3-11`) | **42.9%** (`6-8`) | **3x** R1 WR; `1-1` vs `#17`, `2-0` vs `#9` |
| `B4` → **`#86`** (`W1 AR4 + LR0`) | `Control Brawl: Barricade, Shotter & Grappler` | W1 Top-7 | `28.6%` (`4-10`) | `14.3%` (`2-12`) | **50.0%** (`7-7`) | **`63.0%`** across full 26-deck W1 matrix! |
| `E4` → **`#84`** (`W1 AR4 + LR0`) | `Proactive Dino, Barricade & Grappler` | 16g H2H | — | `12.5%` vs `#17` | **50.0%** vs `#17` | `8-8` vs `#17 Even KG` & `9-7` (`56.3%`) vs `#2 15-Spell` |
| `E6` → **`#85`** (`W1 AR4 + LR0`) | `Anti-Kingdom Vanguard, Eager & Shotter` | 16g H2H | — | `37.5%` vs `#17` | **50.0%** vs `#17` | `8-8` vs `#17` & `11-5` (`68.8%`) vs `#2` (`61.0%` full W1) |
| `C2` (`Full AR4 + LR0`) | `Fodder, Neighbor, Anomaly & Clowns` | Core-16 | `14.3%` (`2-12`) | `35.7%` (`5-9`) | **28.6%** (`4-10`) | **`2-0` sweep vs `#1 Even Kingdom`** & `2-0` vs `#16` (no Zal!) |
| `C3` (`Full AR4 + Zal`) | `Connected→Free Mirror & 0-Cost Chimera` | Core-16 | `7.1%` (`1-13`) | `42.9%` (`6-8`) | **42.9%** (`6-8`) | **`6x` R1 WR!** `avgT=5.4`, `2-0` vs `#1 Even KG` & `#2` |
| `C4` → **`#89`** (`AR4 + Zal`) | `Watchtower, Teleporter & 0-Cost Chimera` | Core-16 | `35.7%` (`5-9`) | `42.9%` (`6-8`) | **50.0%** (`7-7`) | **Ties `#9` (`50.0%`) vs `Core-16`!** `2-0` vs `#13` & `#16`, `1-1` vs `#1` |
| `#9` (`CSV_AR_HYBRID`) | `Agro Arena Kingdom` | Core-16 | `35.7%` (`5-9`) | `35.7%` (`5-9`) | **50.0%** (`7-7`) | **`1-1` vs `#4 Full Machines`**, `2-0` vs `#1 Even KG` & `#16` |
| `#43` (`CSV_AR_HYBRID`) | `AR3/SR1 Solo Champ, Maneater & Decon.` | W1 Top-7 | `14.3%` (`2-12`) | `7.1%` (`1-13`) | **42.9%** (`6-8`) | **3x** R1 WR; `1-1` vs `#17`, `2-0` vs `#9` & `#10` |
| `D1` → **`#87`** (`AR3/KG1`) | `Palisade Shelter, Beverage & Legends` | W1 Top-7 | `35.7%` (`5-9`) | `57.1%` (`8-6`) | **57.1%** (`8-6`) | **`81.0%` (`#3` overall)** in full 26-deck Wave-1 matrix! |
| `D2` → **`#42`** (`AR2/KG2`) | `Crossbowman, Wizard, Maneater & Champ` | W1 Top-7 | `21.4%` (`3-11`) | `21.4%` (`3-11`) | **35.7%** (`5-9`) | Replaced `0.0%` legacy `#42`; `2-0` vs `#10`, `1-1` vs `#18,#2,#21` |
| `D3` → **`#88`** (`AR3/SR1`) | `Deconstructor, Siphon, Shotter & Clowns` | W1 Top-7 | `64.3%` (`9-5`) | `35.7%` (`5-9`) | **35.7%** (`5-9`) | **`71.0%` (`#4` overall)** in full W1 matrix (`3-1` vs `#17`!) |

### Root Causes Fixed Between Round 2 (`77889aa`) and Round 3 (`23c7c59`)
Turn-by-turn replay autopsies after Round 2 isolated four bot tactical leaks that Track 1 resolved in Iteration 3.5 (`c1a7fa2` → `23c7c59`):
1. **`Desperation Dinosaur` Anti-Self-Wipe (`(Play): Destroy all cards on your field`):** Prevented playing Dino #3 from hand over an active Dino + `>= 5` Crowd Members.
2. **Double-Dino (`16 ATK`) Wall-Clear Coordination:** Taught 2-ply combat search to punch `Dino #1` through `0/5 Barricade` / `0/4 Keep` walls so `Dino #2` (`8 ATK`) connects cleanly for `8` face damage.
3. **`ARENA_D_HEADLINE` 12-Tap Draw-Phase Headline Chain:** Enabled pre-tapping `12` Crowd Members in Draw phase (`D`) to Headline facedown `Desperation Dinosaur #2` (or `8C` for `Fan Favorite`) to Front unexhausted without triggering `(Play)` self-wipe.
4. **`Halftime Show` (`6C or 6B`) Pool-Tap Unblocking:** Fixed `Halftime Show` cost payment to tap facedown Crowd pool members efficiently and unlocked `3/3` Arena slot-trading when capped at `3` Arena cards in Front.

---

## 4. Complete 30-Card Arena Dossier (`AR001`–`AR030`)

Telemetry below compares identical paired `406`-game `Scope A–D` elite gauntlet runs (`Wave-1 Top-7` + `Core-16 Sanity Gauntlet` — where average opponent baseline strength exceeds `65%`) from **Round 1 (`ec7a1e3`)** to **Round 3 (`23c7c59`)**, alongside bundled deck homes in the `89`-deck catalog.

| ID | Card Name | Loy · Cost | Type (`Stats`) | R1 Plays (`Games`) · CastWR | R3 Plays (`Games`) · CastWR · AvgT · Stranded | Bundled Homes & Post-Mastery Assessment |
|:---|:---|:---|:---|---:|---:|:---|
| `AR001` | **Taunting Combatant** | `L2 · 1B` | Minion (`0/2`) | `15x` (`8g`) · `0.0%` | `23x` (`12g`) · **33.3%** · `T5.4` · `Str:2` | `#83(3x)`. Surged `0.0% → 33.3%`! Cheap `1B` taunt sponge protecting Solo/Back setups. |
| `AR002` | **Showoff** | `L1 · 2B` | Minion (`2/3`) | `171x` (`66g`) · `10.6%` | `196x` (`67g`) · **29.9%** · `T5.8` · `Str:16` | `#26(4x)`. Attack-then-`Use` Boo engine; nearly **3x** R1 WR, core to `#26` Double-Dino (`53%` W1). |
| `AR003` | **Knockout Killjoy** | `L1 · 1B` | Minion (`1/3`) | `100x` (`57g`) · `8.8%` | `118x` (`59g`) · **22.0%** · `T5.5` · `Str:24` | `#26(2x)`. Solid `1B` `1/3` early stabilizer (+`2.5x` R1 WR) bridging Turns 1–3 into `12B` Dino. |
| `AR004` | **Tag Partner** | `L1 · 1C` | Minion (`1/3`) | `45x` (`24g`) · `4.2%` | `36x` (`24g`) · **25.0%** · `T2.8` · `Str:6` | `#25(3x), #83(3x)`. **6x** R1 WR; drops `1.3` turns earlier (`T2.8`) to bounce/reset Solo lanes. |
| `AR005` | **Fan Favorite** | `L3 · 8C` | Unique (`5/6`) | `45x` (`35g`) · `20.0%` | `123x` (`79g`) · **40.5%** · `T6.7` · `Str:90` | `#3,#25,#27,#43,#83,#87`. **2.7x** more casts, `2.7T` faster (`T9.4→T6.7`), elite **40.5%** closer! |
| `AR006` | **Encore Chant** | `L4 · 4C` | Spell (`1 SPD`) | `36x` (`20g`) · `5.0%` | `32x` (`23g`) · **34.8%** · `T5.4` · `Str:7` | `#25(4x), #83(4x)`. **7x** R1 WR (`5.0% → 34.8%`) once paired with `Fan Favorite` / `Comeback Champ`. |
| `AR007` | **Excite Crowd** | `L0 · 0` | Spell (`1/2`) | `466x` (`170g`) · `10.6%` | `323x` (`152g`) · **27.0%** · `T4.4` · `Str:70` | `10` decks (`#25,#27,#42,#43,#83,#85,#87`, etc.). Anti-lock gating stopped mood-overwrite waste. |
| `AR008` | **Crowd Drawer** | `L2 · 3C` | Minion (`1/3`) | `62x` (`33g`) · `6.1%` | `57x` (`31g`) · **22.6%** · `T5.4` · `Str:73` | `#3(3x), #25(3x), #27(3x)`. Nearly **4x** R1 WR; steady Cheer ramp bridge into `6C`/`8C` threats. |
| `AR009` | **Combo Partner** | `L2 · 2C` | Minion (`1/2`) | `177x` (`95g`) · `10.5%` | `216x` (`106g`) · **21.7%** · `T5.9` · `Str:51` | `#9,#25,#53,#56,#83,#88`. **2x** R1 WR; reliable tempo glue in `#9` (`70%`) & `#88` (`71%`). |
| `AR010` | **Rile Crowd** | `L0 · 0` | Spell (`1/2`) | `276x` (`84g`) · `10.7%` | `228x` (`82g`) · **23.2%** · `T6.0` · `Str:32` | `#26(4x), #84(4x)`. Turn-1 `Rile → Opening Combatant` sequencing more than doubled its WR. |
| `AR011` | **Cheap Shotter** | `L3 · 3B` | Minion (`1/4`) | `214x` (`107g`) · `20.6%` | `320x` (`135g`) · **27.4%** · `T7.0` · `Str:45` | `#9,#84,#85,#86,#88,#89`. Faction MVP Back-row sniper; key engine in `#88` (`71%`), `#9` (`70%`), `#86` (`63%`). |
| `AR012` | **Maneater** | `L2 · 3B` | Minion (`3/2`) | `148x` (`84g`) · `21.4%` | `89x` (`49g`) · **40.8%** · `T9.2` · `Str:58` | `9` decks (`#26,#39,#42,#43,#86,#87,#89`). **#1 CastWR (`40.8%`)** in Arena when held for clean trades! |
| `AR013` | **Solo Champion** | `L2 · 5C` | Minion (`3/5`) | `17x` (`16g`) · `0.0%` | `30x` (`21g`) · **19.0%** · `T6.1` · `Str:51` | `#25(3x), #43(3x), #83(4x)`. `0.0% → 19.0%` (`34.1%` Drawn WR); strict lone-Front check limits frequency. |
| `AR014` | **Noxious Grappler** | `L2 · 6B` | Minion (`3/4`) | `25x` (`21g`) · `19.0%` | `77x` (`44g`) · **34.1%** · `T6.8` · `Str:41` | `#3,#11,#26,#57,#84,#86`. **3x** play volume & **34.1%** CastWR; crushes midgame Front brawls. |
| `AR015` | **Comeback Champ** | `L2 · 6C` | Unique (`6/3`) | `92x` (`68g`) · `22.1%` | `273x` (`160g`) · **34.4%** · `T5.5` · `Str:101` | `14` decks (`#3,#11,#25,#27,#42,#43,#83,#85–#87`). **3x** casts, `2.4T` faster (`T7.9→T5.5`), premier finisher. |
| `AR016` | **Crowd-Fueled Fighter** | `L2 · 8C/8B` | Minion (`3/3`) | `6x` (`6g`) · `33.3%` | `50x` (`37g`) · **18.9%** · `T6.8` · `Str:43` | `#11(3x), #27(2x), #57(3x)`. **8x** casts (`6→50`); playable flex body, though `8` Crowd for `3/3` is steep. |
| `AR017` | **Friendly Combatant** | `L1 · 3C` | Minion (`2/2`) | `56x` (`38g`) · `7.9%` | `20x` (`18g`) · **16.7%** · `T4.5` · `Str:10` | `#3,#11,#27,#39,#71`. Selective gating cut bad enemy heals (`56→20` casts) and **doubled** CastWR. |
| `AR018` | **Tired Combatant** | `L2 · 2B` | Minion (`1/3`) | `536x` (`209g`) · `15.8%` | `570x` (`213g`) · **30.5%** · `T5.3` · `Str:119` | `17` decks. Bread-and-butter `2B` workhorse; nearly **doubled** CastWR (`15.8% → 30.5%`). |
| `AR019` | **Desperation Dinosaur** | `L4 · 12B` | Minion (`8/10`) | `8x` (`6g`) · `16.7%` | `129x` (`62g`) · **27.4%** · `T8.3` · `Str:109` | `#3(3x), #26(3x), #73(4x), #84(3x)`. **`16x` more casts (`8 → 129`)**, `2.7T` earlier (`T11→T8.3`), flagship `[L4]` boss! |
| `AR020` | **Connected Combatant** | `L3 · 4C/4B` | Minion (`1/1`) | `326x` (`181g`) · `16.6%` | `417x` (`197g`) · **27.4%** · `T6.1` · `Str:110` | `10` decks (`#3,#9,#27,#43,#86–#89`). Dual-mood value engine + `C3`/`#89` Zal Mirror/Chimera enabler. |
| `AR021` | **Event Organizer** | `L2 · 2C/2B` | Minion (`1/2`) | `583x` (`286g`) · `11.2%` | `654x` (`288g`) · **25.3%** · `T4.9` · `Str:122` | `14` decks. Most-cast Arena card (`654x`); **+14.1pp** CastWR jump as the primary Crowd engine. |
| `AR022` | **Beverage Distributor** | `L2 · 3C` | Minion (`0/2`) | `56x` (`36g`) · `11.1%` | `103x` (`53g`) · **24.5%** · `T6.6` · `Str:32` | `#11,#27,#57,#71,#87`. Nearly **2x** casts & **2.2x** CastWR; Back-row battery powering `#87` (`81%` W1). |
| `AR023` | **Eager Combatant** | `L1 · 1C` | Minion (`1/1`) | `113x` (`59g`) · `13.6%` | `128x` (`59g`) · **22.0%** · `T4.4` · `Str:11` | `#25(3x), #53(3x), #85(3x)`. Giant-slayer trade logic boosted `#85` to `2-2` vs Even Kingdom & Noble! |
| `AR024` | **Confident Combatant** | `L2 · 1B` | Minion (`2/2`) | `164x` (`82g`) · `15.9%` | `143x` (`76g`) · **21.1%** · `T4.9` · `Str:8` | `#9(3x), #56(3x)`. Efficient `1B` `2/2` aggro pressure in `#9 Agro Arena Kingdom` (`70%` W1). |
| `AR025` | **Opening Combatant** | `L0 · 0` | Minion (`1/1`) | `423x` (`244g`) · `14.3%` | `440x` (`234g`) · **27.8%** · `T5.8` · `Str:56` | `27` decks (universal Arena Turn-1 opener). Nearly **doubled** CastWR (`14.3% → 27.8%`). |
| `AR026` | **Spoilsport** | `L0 · 0` | Minion (`1/1`) | `109x` (`61g`) · `11.5%` | `142x` (`60g`) · **26.7%** · `T7.2` · `Str:39` | `#26(4x)`. **2.3x** CastWR; 0-cost Boo pivot + sacrifice fodder for `#26` Double-Dino (`53%` W1). |
| `AR027` | **Give Prize** | `L0 · 4C` | Spell (`1 SPD`) | `8x` (`8g`) · `12.5%` | `19x` (`16g`) · **31.3%** · `T4.8` · `Str:4` | `#25(3x), #78(2x), #83(4x)`. **2.5x** CastWR (`37.5%` Drawn WR); crisp burst buff on Solo/evasive attackers. |
| `AR028` | **Send in the Clowns** | `L3 · 3B` | Spell (`1 SPD`) | `272x` (`145g`) · `18.6%` | `484x` (`186g`) · **25.8%** · `T7.7` · `Str:55` | `#3,#9,#26,#84,#85,#88,#89`. Discard-gate coaching stopped hand-emptying; `484` high-impact casts. |
| `AR029` | **Halftime Show** | `L3 · 6C/6B` | Spell (`1 SPD`) | `55x` (`36g`) · `11.1%` | `189x` (`77g`) · **26.0%** · `T8.1` · `Str:45` | `#3,#26,#84,#86`. **3.4x** more casts & **2.3x** CastWR after Iteration 3.5 pool-tap unblocking! |
| `AR030` | **Lost Crowd Member** | `L0 · 0` | Minion (`2/1`) | `242x` (`126g`) · `15.9%` | `216x` (`108g`) · **20.4%** · `T5.3` · `Str:15` | `15` decks (`#3,#9,#19,#27,#83,#85,#88`, etc.). Crucial `0`-cost `2/1` aggressive trader & Crowd seed. |

---

## 5. Bundled Catalog Updates (`82 → 89` Decks · `19 → 26` Wave-1 Legal Decks)

All `89` decks in `data/playtest-decks.csv` → `src/data/raw/playtestDecks.json` are verified zero-duplicate 40-card lists (`279/279` tests green under `npm.cmd run check`):
1. **In-Place Upgrades (`3` Slots):**
   - **`#26` (`Pure L4`, Wave-1 Legal):** `AR L4: Mono-Arena Double-Dino, Showoff & Halftime` *(upgraded from `Rile Crowd, Confident Combatant & Dino` — `21.1% → 53.0%` in Wave-1 matrix; `57.1%` vs Top-7 Gauntlet)*.
   - **`#27` (`Pure L4`, Wave-1 Legal):** `AR L4: Beverage Distributor, Comeback Champ & Fan Favorite` *(upgraded `1x Fighter → Fan Favorite` Cheer Midrange curve — `22.4% → 38.0%` in Wave-1 matrix; `3-1` vs both `#2 15-Spell` and `#21 Construct`)*.
   - **`#42` (`Hybrid L2+`, Wave-1 Legal):** `Hybrid AR2/KG2: Wave 1 Crossbowman, Wizard, Maneater & Champ` *(replaced `0.0%` Gauntlet `Keep/Vanilla Pit` build while preserving `KG/AR` `L2/L2` coverage — `0.0% → 35.7%` vs Top-7 Gauntlet; `11.8% → 27.0%` in Wave-1 matrix)*.
2. **New Archetypes Appended (`#83`–`#89`, `7` Slots — `#83`–`#88` Wave-1 Legal, `#89` Ring-2 `+Zal`):**
   - **`#83` (`Pure L4`, Wave-1 Legal):** `AR L4: Mono-Arena Taunting, Tag Partner, Solo Champ & Encore` *(brings `AR001 Taunting Combatant` into the bundled catalog for `30/30` Arena coverage; `35.7%` vs Top-7 Gauntlet, `1-1` vs `#18 Noble`)*.
   - **`#84` (`Pure L4`, Wave-1 Legal):** `AR L4: Wave 1 LR0 Proactive Dino, Barricade & Grappler` *(`46.0%` in full Wave-1 matrix; `8-8` [`50.0%`] vs `#17 Even Kingdom` & `9-7` [`56.3%`] vs `#2 15-Spell` in 16-game H2H)*.
   - **`#85` (`Pure L4`, Wave-1 Legal):** `AR L4: Wave 1 LR0 Anti-Kingdom Vanguard, Eager & Shotter` *(`61.0%` [`#8` overall] in full Wave-1 matrix; `2-2` vs `#17 Even Kingdom` & `2-2` vs `#18 Noble Cavalry`)*.
   - **`#86` (`Pure L4`, Wave-1 Legal):** `AR L4: Wave 1 LR0 Control Brawl (Barricade, Shotter & Grappler)` *(`63.0%` [`#7` overall] in full Wave-1 matrix; `4-0` sweep vs `#9 Agro Arena Kingdom`)*.
   - **`#87` (`Hybrid L2+`, Wave-1 Legal):** `Hybrid AR3/KG1: Wave 1 Palisade Shelter, Beverage & Legends` *(`81.0%` [`#3` overall] in full Wave-1 matrix; `3-1` vs `#2` & `#21`, `4-0` vs `#9`)*.
   - **`#88` (`Hybrid L2+`, Wave-1 Legal):** `Hybrid AR3/SR1: Wave 1 Deconstructor, Siphon, Shotter & Clowns` *(`71.0%` [`#4` overall] in full Wave-1 matrix; **`3-1` [`75%`] vs `#17 Even Kingdom`**)*.
   - **`#89` (`Zal & +Zal`, Ring-2 Full Format):** `Arena L4 (+Zal): Watchtower, Teleporter & 0-Cost Chimera` *(`50.0%` [`7-7`] vs `Core-16` Sanity Gauntlet, tying `#9 Agro Arena Kingdom` against the full 8-faction meta)*.

---

## 6. Post-Optimization Balance Verdict & Human Playtest Watchlist

> **Verdict: Ship Wave-1 Public Beta as-is on `seedTabs.json` (`ec7a1e3` + `23c7c59`). Zero mandatory Arena or Sorcerers card text/stat changes are required.**

All three Wave-1 factions (`Kingdom`, `Sorcerers`, `Arena`) now field multiple `>50%` competitive lists across pure `L4`s and hybrids, Turn-40 draws sit at **`0.6%`**, median game length is **`8` turns** (`mean = 9.25`), and all `30` Arena cards (`AR001`–`AR030`) win games in their natural shells.

### Four Optional Designer Watchlist Notes (Defer Any Changes Until Human 1v1 Feedback)
1. **Kingdom `L4` Ceiling vs Sorcerers (`#17 Even Kingdom` `85.0%`, `#18 Noble Cavalry` `82.0%`):** While Arena now checks Kingdom via `#88 AR3/SR1` (`3–1` vs `#17`), `#85 AR4+LR0` (`2–2` vs `#17` & `#18`), `#9 AR3/KG1` (`3–1` vs `#18`), and `#3 Arena Ramp` (`2–2` vs `#17`), Pure `KG L4` still beats Pure `SR L4` `83.3%` in 2-ply bot play due to free `KGR01 [L0]` mana-less upgrades + `KG016 Noble` / `KG021 Palisade` durability. Human Sorcerers pilots plan multi-turn `Implode` / `Overload` / `Enshroud` turns deeper than 2-ply search, so collect human 1v1 data before touching Kingdom.
2. **Emergent Rules Interaction — `ARR01 [L4]` + Opponent `KG016 Noble` / `KG002 Barrier` Friendly-Fire Redirect:** Because `ARR01 [L4]` grants `[L4]` Arena combatants permission to *"attack any card in Front, including your own Front,"* an opponent's `Noble` or `Barrier` redirect ability can legally redirect `Desperation Dinosaur #1` (`8/10`) into `Desperation Dinosaur #2` (`8/10`) on the Arena player's own Front! Worth confirming with Alex whether `Noble`/`Barrier` redirect is intended to include the attacker's own Front slots against `[L4]` Arena (an awesome flavorful counterplay quirk if intentional, or a 1-line opponent-Front filter if unintentional).
3. **Softest Mid-Cost `[L2]` Flex Cards (`AR016 Crowd-Fueled Fighter` `8C or 8B` `3/3`, `18.9%` CastWR; `AR013 Solo Champion` `5C` `3/5`, `19.0%` CastWR):** `AR016` pays `8` Crowd for a `3/3` (compared to `6C` `6/3` `Comeback Champ` or `8C` `5/6` `Fan Favorite`) as a dual-mood tax. If human deckbuilders never sleeve `AR016`, nudging it to `7C or 7B` (or `3/4`) is a clean, low-risk Wave-2 polish knob.
4. **`AR017 Friendly Combatant` (`L1 3C` `2/2`, `16.7%` CastWR):** Healing/buffing an enemy minion `+2 HP` on entry makes `AR017` narrower than `AR022 Beverage Distributor` (`3C` `0/2`) or `AR008 Crowd Drawer` (`3C` `1/3`) in proactive Cheer shells, though selective bot gating eliminated negative-EV plays.
