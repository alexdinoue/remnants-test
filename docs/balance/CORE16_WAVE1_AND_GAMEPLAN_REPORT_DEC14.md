# `Core-16` Catalog Overhaul, `Wave-1` Launch Meta & `Deck-Based Gameplans` AI Report (Dec 14, 2026)

> **Track:** `Track 3 — Card Balance & Meta Lab` (in collaboration with `Track 1 — Bot Lab`, `Track 2 — Core Engine`, `Track 4 — UI`, and `Track 5 — Lore & Release Roadmap`)  
> **Commits Verified:** `798572c` (Locked Release Plan & 5-Track Map) · `222516c` (Track 5 Lore Bible & 7-Wave Story Outline) · `f9b33a2` (Gameplan AI Spec) · `aaa96ba` (82-Deck `Core-16` & Wave-1 Catalog) · `e436bb9` (Gameplan AI Round 1) · `f13abf6` (Gameplan AI Round 2 + `Gen-050..051` Evolution)  
> **Total Verification Games Run:** **`6,472` deterministic headless games (`0` `STUCK`, `0` `ENGINE_ERROR`, `0` `INVARIANT_VIOLATION`)**

---

## 1. Benchmark Format Decision & 82-Deck Zero-Duplicate Catalog Overhaul

### A. Why We Replaced the Legacy `Core-15` List With **`Core-16` + `Wave-1 Launch Matrix`**
Auditing the original 15-deck list (`STATE_OF_THE_GAME_DEC14.md`) exposed two structural distortions:
1. **`27%` (`4/15`) Broken Pre-Errata / Stall Lists:** `#6 Hand Destruction Sorcs` (`1.8%` WR), `#2 Gene Converter Heaven` (`14.3%`), `#4 Reanimator Magic Tricks` (`16.1%`), and `#14 Full Zal` (`25.9%`, `14/17` of all draws) gave proactive decks `4` free wins, artificially inflating top win rates by `+12%` to `+18%`.
2. **Duplicate Slots & Uneven Faction Representation:** `#1 Even Kingdom` and `#12 Andrea's Even Kingdom` shared `73.9%` (`32/40`) card overlap (`2/15` Kingdom slots), while functional Pure `Zal` and `Void / Purity` had `0` healthy slots.

**Locked Benchmark Format Going Forward:**
1. **`Core-16` Canonical All-Set Meta Benchmark (`#1`–`#16` in `data/playtest-decks.csv`):**
   - **`#1`–`#8` (8 Pure-Faction Flagships — exact 1-per-faction symmetry across all 8 factions):**
     `#1 Even Kingdom` (`KG4`), `#2 SR L4: 15-Spell Overload, Siphon, Wraith & Construct` (`SR4`), `#3 Arena Ramp` (`AR4`), `#4 Full Machines` (`MC4`), `#5 RA L4: Summoning Stone, Cadaver & Foundation Blitz` (`RA4`), `#6 GH L4: Human 2-Starter Husk, Jelleagle, Cube & Lifeform` (`GH4`), `#7 Full Chronites` (`CN4`), `#8 Zal Core: Pure 0-Loyalty Barracks, Monument & Teleporter` (`0-Loyalty Zal`).
   - **`#9`–`#16` (8 Distinct Multi-Faction & Zal Meta Pillars):**
     `#9 Agro Arena Kingdom` (`AR3/KG1`), `#10 Hybrid SR2/KG2` (`SR2/KG2`), `#11 Hybrid AR2/CN2 Beverage Distributor` (`AR2/CN2`), `#12 Hybrid CN3/SR1 Contract + Prism` (`CN3/SR1`), `#13 Hybrid RA2/MC2 Living Zapper King` (`RA2/MC2`), `#14 Hybrid GH2/MC2 (+Zal) Chimera + Raptortoise` (`MC2/GH2 +Zal`), `#15 Drone Spam` (`MC4 +Zal`), `#16 Zal Void: 0-Loyalty Purity (Hand) L1 Soup & 4/4 Chimera` (`0-Loyalty Purity`).
2. **`Wave-1 Launch Sub-Meta Matrix (`20` Strictly `{Kingdom, Sorcerers, Arena}`-Legal Decks):**
   - Evaluates Day-1 public release health (`90` playable cards, zero unreleased off-wave `LR0` splashes, zero `Zal`) across `3` Pure `KG L4`, `6` Pure `SR L4`, `4` Pure `AR L4`, and `7` `L2/L2` & `L3/L1` Wave-1 hybrids.

### B. Full 82-Deck Catalog Cleanup Summary (`data/playtest-decks.csv` → `src/data/raw/playtestDecks.json`)
- **Retired (`14` obsolete/duplicate decks):** 4 broken legacy `L4+Zal`/stall decks (`#2`, `#4`, `#6`, `#14`), 5 high-overlap duplicates (`#12 Andrea's Even Kingdom`, `#74 SR2/KG2`, `#54 20-Spell SR`, `#56 GH3/SR1`, `#8` duplicate `KG2/CN2`, plus 2-of drafts `#9`/`#15`), and 5 synthetic Dec 12 `+Zal` A/B clones (`#41–#44`, `#51`).
- **Added (`10` high-coverage archetypes → `82` total decks):**
  - Completed **`21/21` (`100%`) non-Zal dual-faction pair coverage** by adding `#45 Hybrid KG2/RA2`, `#54 Hybrid MC2/GH2` (No-Zal), `#55 Hybrid MC2/CN2`, and `#59 Hybrid RA2/CN2`.
  - Added **5 strictly Wave-1 `{KG,SR,AR}` Launch-Legal lists:** `#17 KG L4: Wave 1 Even Kingdom (Palisade Launch Legal)`, `#27 AR L4: Beverage Distributor, Comeback Champ & Fighter`, `#41 Hybrid KG3/SR1`, `#42 Hybrid KG2/AR2`, and `#43 Hybrid AR3/SR1`.
  - Added `#31 RA L4: Wandering Spirit, Mausoleum & Master Animator`, `#72 Sorcerers L3 (+Zal): 0-Cost Purity, Acquire MP-Thief & Wraith`, `#73 Zal Void #1: 0-Loyalty Purity Free 2/2 Void-Token Blitz`, and `#75 Zal Void #3: 1/1 MC1/SR1 Purity (Hand) & 4/4 Chimera`.
- Synced UI filters (`'Core Meta (16)'` in `src/components/deckCatalogFilter.ts` & `DeckSelectorPicker.tsx`), engine test fixtures, and Bot Lab `CORE_DECK_IDS` / `defaultAbDeckIds`.

---

## 2. `Deck-Based Gameplans` AI Collaboration (`src/sim/ai/gameplan.ts`)

Working across two full design → implementation → `1,944`-game replay-autopsy → evolutionary cycles (`e436bb9` → `f13abf6`) with **Track 1 (`Bot Lab`)**, `champion` (`hybridBot`) now runs a dynamic **40-Card Deck Gameplan Strategist Layer** (`src/sim/ai/gameplan.ts`, **zero hardcoded deck IDs** and **zero hardcoded card IDs** in production code):

1. **Dynamic 40-Card Win-Con & Clock Introspection (`inferDeckGameplan`):** Classifies any bundled or player-built 40-card deck into `SWARM_COMBO_RUSH`, `RAMP_INEVITABILITY_SCALE`, `BURN_ARTILLERY_TEMPO`, `ATTRITION_PRISON_CONTROL`, or `GRAVEYARD_RECURSION_ENGINE`, estimates turn clocks (`3.8–8.5`), and tags Turn-1 setup enablers (including dynamic `LR0` `A1` high-HP walls like `0/6 Rotting Refuse`), triggered multiplier engines, and high-curve bombs.
2. **7-Card Package Mulligans (`choosePackageMulligan`):** Evaluates all `2^N` keep/ship subsets of an opening hand as a cohesive strategic package — scaling Turn-1 quotas to actual deck 1-drop density (preventing `0-LV1` `Even Kingdom` over-mulligans), shedding `2nd+` copies of `Unique` or high-curve `LV7+`/`8C+`/`8B+`/`8P+` bombs, restraining `Arena [L1+]` swaps (where spare cards convert into permanent `Crowd Members`), and preserving archetype synergy pairs.
3. **"Who's the Beatdown?" Posture & 2-Turn Lethal Pivot (`computeStrategicPosture`):** Compares own deck clock against public-info `inferOpponentClock` (`BEATDOWN` face pressure vs `CONTROL_INEVITABILITY` HP conservation & enemy engine denial vs `TWO_TURN_LETHAL_SETUP` burn/overkill pivot when `oppHp <= twoTurnReach`).
4. **`DESPERATION` Survival Cliff & Fair Unordered-Deck Out-Digging (`detectDesperationAndScoreOuts`):** Penalizes (`-40.0`) passive "lose-slower" lines that still leave guaranteed next-turn lethal on board without a `Reply`-speed breaker, and inspects the unordered `player.deck` multiset (fair decklist knowledge, zero deck-order peeking) to prioritize draw/loot/tutors *first* in `Group` phase when hand holds `0` answers.
5. **Whole-Turn Sequencing & Multi-Turn Resource Holds:**
   - Draws/tutors *before* irreversible `MP`/`Husk`/discard/slot commitments; cost discounts & triggered engines (`Keep`, `Chronite Prism`, `Beverage Distributor`, `Gene Converter`) *before* consumers; minimum-hand-size gated cards (`"while in a hand with 5 or fewer cards"`, e.g. `Master Animator`) sequenced *first* before hand-shrinking plays.
   - **Multi-Turn `Crowd Member` Floating (`ARR01`):** Pre-prunes unspendable own-turn `EXHAUST_CROWD_MEMBER` taps (`Arena Ramp` now floats **`6.30` unexhausted Crowd-Member-turns/game** across `End` phase instead of letting Cheers/Boos evaporate!).
   - **Reactive-Only `Enshroud (Hand)` & `Reply` Fuel Holds:** Holds `Repliable` battle-damage fogs (`OB1`) + required spare fuel across `End` phase for opponent `Combat` instead of burning cards proactively on own `Group` phase.
   - **Machines `Stored Power` Banking, Kingdom `>= LV` `End`-Discard Holds, & `-45.0` Self-Damage Lethal Guard.**

### Paired-Seed Behavioral Progression (`1,944` Games × 3 Checkpoints = `5,832` Matched Games, `0` Errors)

| Metric / Archetype | Pre-Gameplan (`aaa96ba`) | Round 1 (`e436bb9`) | Round 2 Final (`f13abf6`) | Net Shift & Behavioral Takeaway |
| :--- | :---: | :---: | :---: | :--- |
| **`Core-16` `<= 4 HP` Desperation Comeback Wins** | `96` | `106` | **`115`** | **`+19.8%`** more games won from `<= 4 HP` via survival cliff + out-digging |
| **`Core-16` Avg Mulligan Swaps / Hand** | `0.00` | `0.78` | **`0.53`** | Selective package mulligans (`Even Kingdom` calibrated `1.79 → 0.73`, `Arena` `2.04 → 0.57`) |
| **`Arena Ramp` Floated Crowd-Member-Turns / Game** | `0.00` | `0.00`* | **`6.30`** | Multi-turn `Crowd Member` floating active (`#11 AR2/CN2` also floats **`6.20`**/game) |
| **`#16 0-Loyalty Purity (Hand) L1 Soup` (`Core-16`)** | `55.0%` | `65.0%` | **`61.7%`** | **`+6.7%`** (`Mull = 2.00` actively finds `Purity` / `4/4 Chimera`) |
| **`#4 Full Machines` / `#15 Drone Spam` (`Core-16`)** | `65.0%` / `67.5%` | `73.3%` / `75.8%` | **`72.5%` / `70.8%`** | **`+7.5%` / `+3.3%`** from curve mulligans + `Stored Power` banking |
| **`#10 Hybrid SR2/KG2` (`Core-16`)** | `54.2%` | `60.8%` | **`59.2%`** | **`+5.0%`** from `TWO_TURN_LETHAL_SETUP` artillery burn pivot |
| **`#3 Arena Ramp` (`Core-16`)** | `11.7%` (`14w`) | `6.7%` (`8w`) | **`16.7%` (`20w`)** | **`+5.0%` (`+43%` more wins)** once own-turn Cheer/Boo evaporation was eliminated |
| **`KG L4: Wave 1 Even Kingdom` (`Wave-1`)** | `78.9%` (`9.2t`) | `81.6%` (`8.2t`) | **`82.9%` (`8.1t`)** | **`+4.0%` & `1.1` turns faster** (`#1` overall in Wave-1 Launch Meta!) |
| **`AR L4: Beverage Distributor` (`Wave-1`)** | `22.4%` (`17w`) | `22.4%` (`17w`) | **`31.6%` (`24w`)** | **`+9.2%` (`+41%` more wins)** in Wave-1 via Crowd floating + engine sequencing |
| **`SR L4: Reforger, Reset & Golem` (`Wave-1`)** | `36.8%` (`28w`) | `46.1%` (`35w`) | **`46.1%` (`35w`)** | **`+9.3%`** in Wave-1 mid/late-game attrition |
| **`Hybrid KG2/AR2: Keep & Champ` (`Wave-1`)** | `14.5%` (`11w`) | `26.3%` (`20w`) | **`22.4%` (`17w`)** | **`+7.9%`** from `Quarry -> Keep` before textless cantrips |
| **`SR L4: Enshroud + Reconstitute` (vs `Core-16`)** | `12.5%` (`4-28`) | `12.5%` (`4-28`) | **`25.0%` (`8-24`)** | **`2.0x` (`+12.5%`)** once `Enshroud (Hand)` stopped firing proactively on own turn! |
| **`Sorcerers L3 (+Zal): Acquire + Purity` (vs `Core-16`)** | `12.5%` (`4-28`) | `21.9%` (`7-25`) | **`28.1%` (`9-23`)** | **`2.25x` (`+15.6%`)** vs `Core-16` |
| **`Hybrid MC2/CN2` / `Hybrid MC2/GH2` (vs `Core-16`)** | `84.4%` / `75.0%` | `84.4%` / `84.4%` | **`90.6%` / `84.4%`** | **`+6.2%` / `+9.4%`** on new dual-faction completion archetypes |
| **Head-to-Head vs `heuristic` (`64` `Core-16` games)** | — | — | **`59-5-0` (`92.2%`)** | **`4-0` sweeps on `13/16` `Core-16` decks** (`0` draws, `0` errors) |

---

## 3. Final Post-Gameplan Meta Leaderboards (`f13abf6`)

### A. `Core-16` Canonical All-Set Meta Leaderboard (`960` Symmetric Games · `120` Games/Deck)
- **Global Health:** `P1 = 55.2%`, `P2 = 43.3%`, `Draws = 1.5%`, Turn Quartiles **`p25 = 5`, `median = 7`, `mean = 8.52`, `p75 = 10`**.

| Rank | Row | Deck (`Core-16`) | Faction / Loyalty | WR | Record | Avg Turns | Mull/Hand | Floated Crowds |
| :---: | :---: | :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| 1 | `#12` | **Hybrid CN3/SR1: Contract, Chronite Prism & Deconstructor** | `CN:3, SR:1` | **86.7%** | `104-16-0` | `5.9` | `0.00` | `0.00` |
| 2 | `#4` | **Full Machines** | `MC:4` | **72.5%** | `87-32-1` | `7.1` | `1.88` | `0.00` |
| 3 | `#15` | **Drone Spam** | `MC:4 + Zal` | **70.8%** | `85-35-0` | `7.2` | `1.22` | `0.00` |
| 4 | `#14` | **Hybrid GH2/MC2 (+Zal): Effect-Immune Chimera & Raptortoise** | `MC:2, GH:2 + Zal` | **68.3%** | `82-36-2` | `7.7` | `0.43` | `0.00` |
| 5 | `#13` | **Hybrid RA2/MC2: Embalmed King, Living Zapper & Collector** | `RA:2, MC:2` | **61.7%** | `74-41-5` | `9.9` | `0.05` | `0.00` |
| 6 | `#16` | **Zal Void: 0-Loyalty Purity (Hand) L1 Soup & 4/4 Chimera** | `0-Loyalty + Zal` | **61.7%** | `74-46-0` | `8.1` | `2.00` | `0.00` |
| 7 | `#9` | **Agro Arena Kingdom** | `AR:3, KG:1` | **60.0%** | `72-46-2` | `9.7` | `0.13` | `0.77` |
| 8 | `#10` | **Hybrid SR2/KG2: Fireball, Mage, Crossbowman & Conjure** | `KG:2, SR:2` | **59.2%** | `71-49-0` | `7.5` | `0.00` | `0.00` |
| 9 | `#1` | **Even Kingdom** | `KG:4` | **56.7%** | `68-47-5` | `10.2` | `0.73` | `0.00` |
| 10 | `#2` | **SR L4: 15-Spell Overload, Siphon, Wraith & Construct** | `SR:4` | **48.3%** | `58-62-0` | `8.8` | `0.01` | `0.00` |
| 11 | `#11` | **Hybrid AR2/CN2: Beverage Distributor, Tired Acolyte & Fighter** | `AR:2, CN:2` | **43.3%** | `52-68-0` | `7.9` | `0.40` | `6.20` |
| 12 | `#8` | **Zal Core: Pure 0-Loyalty Barracks, Monument & Teleporter** | `0-Loyalty + Zal` | **25.8%** | `31-85-4` | `11.7` | `0.00` | `0.00` |
| 13 | `#6` | **GH L4: Human 2-Starter Husk, Jelleagle, Cube & Lifeform** | `GH:4` | **25.0%** | `30-88-2` | `8.3` | `0.96` | `0.00` |
| 14 | `#3` | **Arena Ramp** | `AR:4` | **16.7%** | `20-98-2` | `9.4` | `0.57` | `6.30` |
| 15 | `#7` | **Full Chronites** *(note `#38 CN L4 Prism/Extend` is stronger)* | `CN:4` | **16.7%** | `20-100-0` | `6.7` | `0.00` | `0.00` |
| 16 | `#5` | **RA L4: Summoning Stone, Cadaver & Foundation Blitz** | `RA:4` | **15.0%** | `18-97-5` | `10.4` | `0.06` | `0.00` |

### B. `Wave-1` Launch Format Leaderboard (`{Kingdom, Sorcerers, Arena}` Only · `20` Decks · `760` Symmetric Games · `76` Games/Deck)
Every single one of the **3 Wave-1 launch factions (`Kingdom`, `Sorcerers`, `Arena`)** places multiple archetypes above `50%`:

| Rank | Wave-1 Legal Archetype | Loyalty | WR | Record | Avg Turns |
| :---: | :--- | :--- | :---: | :---: | :---: |
| 1 | **KG L4: Wave 1 Even Kingdom (Palisade Launch Legal)** | `KG:4` | **82.9%** | `63-13-0` | `8.1` |
| 2 | **KG L4: Noble Cavalry & Ramp** | `KG:4` | **81.6%** | `62-14-0` | `10.7` |
| 3 | **Agro Arena Kingdom** | `AR:3, KG:1` | **73.7%** | `56-20-0` | `9.5` |
| 4 | **Hybrid SR2/AR2: Maneater, Enforcer, Wraith & Conjure** | `SR:2, AR:2` | **72.4%** | `55-21-0` | `8.7` |
| 5 | **Hybrid SR2/KG2: Fireball, Mage, Crossbowman & Conjure** | `SR:2, KG:2` | **67.1%** | `51-25-0` | `7.1` |
| 6 | **SR L4: 15-Spell Overload, Siphon, Wraith & Construct** | `SR:4` | **64.5%** | `49-27-0` | `8.9` |
| 7 | **SR L4: Construct & Whirling Artillery** | `SR:4` | **64.5%** | `49-26-1` | `9.9` |
| 8 | **SR L4: Implode, Enforcer & Wraith Control** | `SR:4` | **55.3%** | `42-34-0` | `10.5` |
| 9 | **KG L4: Keep Vanilla Cantrip Legion** | `KG:4` | **53.9%** | `41-31-4` | `12.4` |
| 10 | **Hybrid KG3/SR1: Wave 1 Noble, Cavalry & Deconstructor** | `KG:3, SR:1` | **52.6%** | `40-36-0` | `8.3` |
| 11 | **Hybrid AR3/SR1: Wave 1 Solo Champion, Maneater & Deconstructor** | `AR:3, SR:1` | **51.3%** | `39-37-0` | `7.6` |
| 12 | **Minion Sorcs** | `SR:4` | **48.7%** | `37-39-0` | `9.2` |
| 13 | **SR L4: Reforger, Reset, Puppeted Golem & Mana Leech** | `SR:4` | **46.1%** | `35-41-0` | `10.5` |
| 14 | **Hybrid SR3/KG1: Palisade, Mana Battery, Wraith & Spells** | `SR:3, KG:1` | **43.4%** | `33-43-0` | `9.5` |
| 15 | **AR L4: Beverage Distributor, Comeback Champ & Fighter** | `AR:4` | **31.6%** | `24-50-2` | `10.2` |
| 16 | **AR L4: Solo Champion, Give Prize & Encore** | `AR:4` | **26.3%** | `20-55-1` | `10.9` |
| 17 | **Hybrid KG2/AR2: Wave 1 Keep, Comeback Champ & Vanilla Pit** | `KG:2, AR:2` | **22.4%** | `17-59-0` | `7.1` |
| 18 | **SR L4: Enshroud, Reconstitute, Overload & Construct Scale** | `SR:4` | **19.7%** | `15-61-0` | `8.3` |
| 19 | **AR L4: Rile Crowd, Confident Combatant & Dino** | `AR:4` | **18.4%** | `14-59-3` | `15.4` |
| 20 | **Arena Ramp (Wave 1 Legal: AR030 over GH029)** | `AR:4` | **15.8%** | `12-63-1` | `11.1` |

---

## 4. Updated Balance Watchlist (Zero Card Mutations Made — Ready for Designer Review)

1. **Wave-1 `{Kingdom, Sorcerers, Arena}` Launch Balance Is Very Close to Ship-Ready:**
   - `14` of `20` Wave-1 decks sit between `43.4%` and `82.9%`, with **Spell-Based Sorcerers (`15-Spell Overload` `64.5%`, `Implode/Enforcer` `55.3%`, `SR2/AR2` `72.4%`, `SR2/KG2` `67.1%`)**, **Fast/Midrange Arena (`Agro AR3/KG1` `73.7%`, `AR3/SR1` `51.3%`, `AR L4 Beverage Distributor` `31.6%`)**, and **Kingdom (`Even Kingdom` `82.9%`, `Noble Cavalry` `81.6%`, `Keep Legion` `53.9%`)** all thriving.
   - **Two Wave-1 Watch Items:**
     - `KG L4` (`Even Kingdom` `82.9%` & `Noble Cavalry` `81.6%`) rules the Wave-1 sub-meta once `Chronites` and `Machines` are absent (`KG016 Noble`'s `+2 LV` + `Pay 2` + attack-redirect and `KG001 Firestorm` remain the top Wave-1 power ceiling).
     - Pure `AR L4` (`31.6%` max vs `AR3/KG1` `73.7%` and `SR2/AR2` `72.4%`): `ARR01 [L4]` (attacking own/no-HP Front cards) gives much less raw combat/economy lift than splashing `1–2` points of `Kingdom`, `Sorcerers`, or `Chronites` while `ARR01` caps active Arena Front fighters at `3`.
2. **Full-Set (`Core-16` + Hybrids) Outliers Uncovered Today:**
   - **`#12 Hybrid CN3/SR1` (`86.7%` `Core-16`, `AvgT = 5.9`)** and **newly built `#55 Hybrid MC2/CN2: Future Flatten, Striker Overkill & Zapper` (`90.6%` vs `Core-16`, `AvgT = 6.5`!)**: Both combine `Chronites [L2]` (`+1` Draw, direct `Future` hand-plays like `CN054 Flatten` setting any boss to `1 HP` or `CN004 Contract` `-2 DUR`, and `Past`-row attacks) with hyper-efficient partner finishers (`MC016 Striker` overkill trample for `N - 1` lethal player damage off `1-HP` `Flatten` targets, or `CN031 Chronite Prism` + `SR018 Deconstructor`).
   - **`Machines` (`Full Machines` `72.5%`, `Drone Spam` `70.8%`, `GH2/MC2 +Zal` `68.3%`, `RA2/MC2` `61.7%`):** Removing the 4 broken `Core-15` punching bags + Patch 2's `1-DMG` `MC004 Drone Cannon` compressed `Full Machines` and `Drone Spam` out of the `85%–95%` danger zone down into a manageable **`70.8%–72.5%`** Tier-1 band!

---

## 5. Track 5 Launch & Canon / Implied Lore Highlights

`Track 5` (`Remnants [5] - Lore, Story Beats & Release Roadmap`, conversation `369e2005-a486-4d46-b302-f7945948a6d3`) is live and published two foundational documents (`222516c`):
- [LORE_BIBLE_AND_IMPLICATIONS_DRAFT.md](file:///c:/Users/udons/Documents/GitHub/remnants-test/docs/lore/LORE_BIBLE_AND_IMPLICATIONS_DRAFT.md) — Complete 293-row canon & card-art audit strictly separating **Part I (Explicitly Verified Canon)** from **Part II (Implied Worldbuilding Hypotheses & 8 Open Canon Questions for Alex)**.
- [STORY_BEAT_WAVE_OUTLINE.md](file:///c:/Users/udons/Documents/GitHub/remnants-test/docs/release/STORY_BEAT_WAVE_OUTLINE.md) — Episodic narrative roadmap from **Wave 1 (`Prologue: The Broken Crowns` — `Kingdom · Sorcerers · Arena`)** through **Wave 6 (`Set 1 Finale: Return of the Old Empire — Zal`)** into **Wave 7+ (`Set 2: "Alliance"` Dual-Faction Covenants)**, including `storyChapterId` hooks for `ReleaseFormatSpec` and `7` canon-seeded `"Alliance"` pact concepts.
