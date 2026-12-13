# Overnight Round 2 & Round 3 Report: Human-Play GH/SR Lab, 270-Card Multi-Faction Audit & Replay Autopsies (Dec 13, 2026)

## 1. Executive Summary
Following Round 1 (`gen-035`, `61` bundled decks), we executed two additional full replay-autopsy + Bot Lab coaching + deck-discovery cycles (**Cycle 3 → `gen-042` @ `2877d36`** and **Cycle 4 → `gen-043` @ `fefb544`**, `0` card stat/rule edits in `src/data/raw/seedTabs.json`):

1. **Human-Play GH & SR Diagnostics (Wave 4 — `12` Decks, `~1,040` Games):**
   - Diagnosed why earlier bots leaned on `10–14` free `0`-cost bodies in Gene Hunters (tactical lookahead couldn't bridge `2`-step `GHR01` Turn-1 Husk chains, `Amorphous Mass` `(Play)` re-triggers, `Ultimate Lifeform` dual-mode Absorb scaling, or `Enshroud (Hand) + Reconstitute` Oblivion fog loops).
   - After Cycle 3 (`gen-042`) & Cycle 4 (`gen-043`) coaching, **human-style low-starter Gene Hunters (`2–3` zero-cost bodies total!) outperformed every `12`-starter swarm**:
     - **`GH-W5 #12` (`GH L4: Human 2-Starter Husk, Jelleagle, Cube & Lifeform` — ONLY `2` zero-cost cards in 40!)** reached **`45.0%` Core-15 WR (`26-32-2` / `60g`)** and **`25.0%` Top-8 WR (`8-24-0`, `2-2` vs `Even Kingdom`!)** on `gen-043` — our **all-time Pure `GH L4` record** (`+26.2%` over the original `18.8%` `Full Gene Hunters` baseline).
     - **`GH-W4 #3` (`Hybrid GH3/SR1: 3-Starter Amorphous Mass, Beever & Lifeform` — ONLY `3` zero-cost cards!)** hit **`50.8%` Core-15 WR (`30-29-1`, `AvgT=9.8`)** on `gen-042` (`40.8%` on `gen-043`), becoming the first Gene Hunters deck to break `50%` on the 15-deck Core Matrix.
   - **`SR-W4 #7` (`SR L4: Enshroud, Reconstitute, Overload & Construct Scale`) DOUBLED from `22.5%` → `45.8%` Core-15 WR (`26-31-3`, `AvgT=11.4` turns, `3-1` vs `Even Kingdom`, `2-2` vs `Andrea's Even Kingdom`)** on `gen-043` once Cycle 4 stopped `0`-MP Regroup board-casts of `Enshroud` from obliterating `Overload`.
   - **`SR-W4 #9` (`SR L4: Reforger, Reset, Puppeted Golem & Mana Leech`)** hit **`50.8%` Core-15 WR (`37.5%` Top-8)**, proving previously `0`-deck `SR023 Reforger`, `SR019 Reset`, and `SR017 Puppeted Golem` are competitive in pure `SR L4`.
2. **All 8 Factions, Anti-S Tech & 100% Catalog Coverage (`270/270` Playable Cards Exercised in Wave 5 — `14` Decks, `~1,040` Games on `gen-043`):**
   - Built and tested 14 multi-faction decks covering every remaining `0`-deck card across **Arena, Reanimators, Chronites, Sorcerers, Gene Hunters, and Zal**, plus dedicated **Anti-S Meta Tech** builds (`TECH-W5 #10` & `TECH-W5 #11`).
   - Discovered multiple new S/A-tier non-Machine archetypes using previously unplayed cards:
     - **`CN-W5 #8b` (`Hybrid CN3/SR1: Contract, Chronite Prism & Deconstructor`)**: **`90.0%` Core-15 WR (`54-6-0`, `AvgT=5.5`, `8-0` vs both `Even Kingdom` lists, `2-2` vs `Full Machines`)**!
     - **`SR-W4 #12` (`Hybrid SR2/MC2: Collector, Zapper, Deconstructor & Conjure`)**: **`85.0%` Core-15 WR (`51-9-0`, `AvgT=6.1`, `75.0%` Top-8 — with `0` copies of `Drone Cannon` or `Defender`!)**
     - **`AR-W5 #3` (`Hybrid AR2/CN2: Beverage Distributor, Tired Acolyte & Fighter`)**: **`76.7%` Core-15 WR (`46-14-0`, `53.1%` Top-8, `8-0` vs both `Even Kingdom` lists!)**
     - **`TECH-W5 #11` (`Hybrid SR2/KG2: Anti-Meta Deconstructor, Mage & Sapper Tech`)**: **`70.0%` Core-15 WR (`42-18-0`, `46.9%` Top-8, `8-0` vs both `Even Kingdom` lists, `0-4` vs `Drone Spam`/`Full Machines`)**
     - **`RA-W5 #6` (`Hybrid RA2/MC2: Embalmed King, Living Zapper & Collector`)**: **`68.3%` Core-15 WR (`41-19-0`, `57.8%` Top-8)**
     - **`CN-W5 #7b` (`CN L4: Chronite Prism, Extend, Expand & Shooting Star`)**: **`58.3%` Core-15 WR (`35-25-0`, `AvgT=8.0`, `3-1` vs `Even Kingdom`)**
     - **`AR-W5 #2` (`Hybrid AR3/RA1: Tired Tribal Beverage Distributor & Fighter`)**: **`58.3%` Core-15 WR (`33-23-4`, `46.9%` Top-8, `AvgT=12.7` turns!)**
3. **Major Engine `0-DUR` Multi-Flip Infinite-Loop Catch (`CN019 Accelerate` ↔ `CN020 Decelerate` in `resolveZeroDurForPlayer` / `CONTINUE_ZERO_DUR`):**
   - Testing previously `0`-deck `CN019 Accelerate` (`DUR 0`) in `CN-W5 #7` (`Chronites L4`) uncovered an **infinite `0-DUR` flip loop in `src/engine/phases.ts`**: whenever `CN019 Accelerate` (`DUR 0`) is checked for `0-DUR` destruction alongside at least one other `0-DUR` Chronites card (`chroniteFlips.length >= 2`), `resolveZeroDurForPlayer` prompts for flip order, flips `Accelerate (DUR 0)` into `CN020 Decelerate` (`DUR 0`), and then `CONTINUE_ZERO_DUR` re-scans all `currentDur <= 0` cards from scratch without excluding already-flipped cards — flipping `Decelerate ↔ Accelerate` endlessly on the same turn until `ACTION_CAP`! Removing `CN019` (`CN-W5 #7b`) eliminated all `12` draws and jumped `CN L4` from `48.3%` → **`58.3%` (`0` draws)**. Handed off to Track 2.

---

## 2. Wave 4 Telemetry Table (Human-Play GH & Unturned SR Lab)

| Deck ID | Archetype & Key Cards Tested | `0`-Cost Bodies | Top-8 S/A (`32g`) | Core-15 Matrix (`60g`) | Avg Turns | Bundled? |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| `w4-sr2-mc2-arcane-tech-zapper` | **SR2/MC2:** Collector, Zapper, Striker, Deconstructor, Conjure (`0` Cannons!) | `6` | **`75.0%`** (`24-8-0`) | **`85.0%`** (`51-9-0`) | `6.1` | **CSV `#69`** |
| `w4-gh3-sr1-amorphous-retrigger` | **GH3/SR1:** 4x Amorphous Mass, 3x Ultimate Lifeform, Beever, Slimalgae, Scholar | **`3`** | **`28.1%`** (`9-23-0`) | **`50.8%`** (`gen-042`) / `40.8%` (`gen-043`) | `9.8` | **CSV `#66`** |
| `w4-sr4-unturned-reforger-reset-leech` | **SR L4 Unturned:** Reforger, Reset, Puppeted Golem, Mana Leech, Whirling Golem | `4` | **`37.5%`** (`12-20-0`) | **`50.8%`** (`30-29-1`) | `9.9` | **CSV `#64`** |
| `w4-sr4-enshroud-reconstitute-construct-scale` | **SR L4 Scale (`gen-043`):** Enshroud + Reconstitute + Overload + Construct | `7` | `6.3%` (`gen-042`) | **`45.8%`** (`26-31-3`, `3-1` vs Even KG!) | **`11.4`** | **CSV `#63`** |
| `w4-gh4-human-husk-amorphous-lifeform` | **Pure GH L4 Human v1:** 4x Amorphous Mass, 4x Ultimate Lifeform, Beever, Slimalgae | **`2`** | `0.0%` (`0-32-0`) | **`44.2%`** (`25-32-3`) | `8.7` | Upgraded → `#62` |
| `w4-gh3-ra1-soul-lifeform-reanimator` | **GH3/RA1:** Sacrificial Soul → 1-HP Slimalgae / Lifeform / Amorphous | `7` | `15.6%` (`5-27-0`) | **`42.5%`** (`25-34-1`) | `9.3` | **CSV `#68`** |
| `w4-gh2-ar2-gene-vault-champ` | **GH2/AR2:** Gene Vault → Comeback Champ & Maneater + Jelleagle | `6` | **`21.9%`** (`7-25-0`) | **`41.7%`** (`23-33-4`) | `9.5` | **CSV `#67`** |
| `playtest-full-gene-hunters` | **Core `#15` Baseline** (`Full Gene Hunters`, untouched list on `gen-042`) | `4` | — | **`33.0%`** (`18-37-1` / `56g`) | `9.1` | Core `#15` |
| `w4-gh4-jelleagle-cube-control` | **Pure GH L4:** 4x Jelleagle (`0`-deck), 3x Consumption Cube, Lifeform | `4` | `12.5%` (`4-28-0`) | `29.2%` (`16-41-3`) | `10.7` | Merged → `#62` |
| `w4-gh3-kg1-unturned-plague-wrangler-latent` | **GH3/KG1 Unturned:** Persistent Plague, Gene Wrangler, Latent Potential | `10` | `15.6%` (`5-27-0`) | `25.8%` (`15-44-1`) | `10.2` | Diagnostic |
| `w4-sr3-cn1-enshroud-respawner-scale` | **SR3/CN1:** Enshroud + Reconstitute + Respawner + Looper | `8` | **`25.0%`** (`8-24-0`) | `22.5%` (`13-46-1`) | `9.2` | Diagnostic |
| `w4-sr4-unturned-numb-lockdown-regenerate` | **SR L4 Pre-Patch-1 Baseline:** Current Numb + Lockdown + Regenerate | `4` | `15.6%` (`5-27-0`) | — | `7.5` | Pre-Patch Baseline |

---

## 3. Wave 5 Telemetry Table (Multi-Faction, `0`-Deck Cards & Anti-S Tech on `gen-043`)

| Deck ID | Archetype & Unturned / Tech Cards Tested | Top-8 S/A (`32g`) | Core-15 Matrix (`60g`) | Avg Turns | Notable Matchups (Core-15) | Bundled? |
| :--- | :--- | :---: | :---: | :---: | :--- | :---: |
| `w5-cn3-sr1-contract-prism-deconstructor-clean` | **CN3/SR1 Clean:** `CN003` Extend/Contract, `CN031` Chronite Prism, Time Siphon, Deconstructor | **`81.3%`*** | **`90.0%`** (`54-6-0`) | `5.5` | `8-0` vs Even KG lists, `3-1` vs KG2/CN2, `2-2` vs Full MC | **CSV `#73`** |
| `w5-ar2-cn2-tired-beverage-fighter` | **AR2/CN2 "Tired" Pit:** `AR022` Beverage Distributor, Tired Combatant, Tired Acolyte, Fighter | **`53.1%`** (`17-15-0`) | **`76.7%`** (`46-14-0`) | `6.7` | **`8-0` vs Even KG lists**, `4-0` vs Arena Ramp | **CSV `#71`** |
| `w5-tech-sr2-kg2-anti-machine-kingdom-breaker` | **Anti-S Tech SR2/KG2:** 4x Deconstructor, 4x Mage, 3x Sapper, 4x Crossbowman, 3x Siphon | **`46.9%`** (`15-17-0`) | **`70.0%`** (`42-18-0`) | `6.2` | **`8-0` vs Even KG lists**, `0-4` vs Drone Spam & Full MC | **CSV `#74`** |
| `w5-ra2-mc2-living-zapper-king` | **RA2/MC2 Cyber-Necro:** `RAR01 [L2]` Living Machines, Embalmed King → free `5/5` Zapper, Cadaver | **`57.8%`** (`18-13-1`) | **`68.3%`** (`41-19-0`) | `8.0` | `2-2` vs Even KG, `2-2` vs KG2/CN2, `1-3` vs Drone Spam | **CSV `#72`** |
| `w5-cn4-prism-extend-expand-clean` | **CN L4 Clean:** `CN031` Chronite Prism, `CN003` Extend, `CN055` Expand, Capsule/Star | — | **`58.3%`** (`35-25-0`) | `8.0` | `3-1` vs Even KG, `3-1` vs Arena Ramp, `0` draws! | **CSV `#65`** |
| `w5-ar3-ra1-tired-beverage-dino` | **AR3/RA1 "Tired" Tribal:** `AR022` Beverage Distributor + Tired Combatant + Tired Mason | **`46.9%`** (`15-17-0`) | **`58.3%`** (`33-23-4`) | **`12.7`** | `2-2` vs Even KG, `4-0` vs Full Chronites | **CSV `#70`** |
| `w5-tech-ar2-kg2-maneater-sapper-hunters` | **Anti-S Midrange AR2/KG2:** 4x Maneater, 3x Sapper, 4x Crossbowman, 4x Archer | **`34.4%`** (`11-21-0`) | **`55.0%`** (`33-27-0`) | `8.8` | `2-2` vs Andrea's Even KG, `0-4` vs Drone Spam & Full MC | Diagnostic |
| `w5-cn4-prism-accelerate-extend-expand` | **CN L4 w/ `CN019`:** Exposed `CN019 Accelerate ↔ CN020 Decelerate` `[L4]` `0-DUR` Draw loop! | `37.5%` (`10-18-4`) | `48.3%` (`23-25-12`) | `6.3` | `12` `ACTION_CAP` draws from `[L4]` `0-DUR` loop | Loop Catch! |
| `w5-gh4-human-2starter-jelleagle-lifeform-v2` | **Pure GH L4 Human v2 (`2` Free Bodies!):** Husk + Amorphous + Jelleagle + Cube + Lifeform | **`25.0%`** (`8-24-0`) | **`45.0%`** (`26-32-2`) | `9.3` | **`2-2` vs Even KG**, `3-1` vs Arena Ramp, `4-0` vs Full GH | **CSV `#62`** |
| `w5-ar4-beverage-taunting-dino-ramp` | **AR L4 Unturned:** `AR022` Beverage Distributor, `AR001` Taunting Combatant, `3x` Dino | `21.9%` (`6-24-2`) | `37.5%` (`21-36-3`) | `12.1` | `1-3` vs Full Machines (Top-8), `3-1` vs Full RA | Diagnostic |
| `w5-ra3-kg1-lonely-visage-living-archers` | **RA3/KG1 Unturned:** `RA020` Lonely Visage, `RA023` Nosy Neighbor, Living Archers, Cadaver | `18.8%` (`4-24-4`) | — | `9.9` | 1-HP units swept by Top-8 pingers | Diagnostic |
| `w5-ra4-cadaver-spirit-animator` | **RA L4 Unturned:** `RA022` Wandering Spirit, `RA023` Nosy Neighbor, `4x` Cadaver, Animator | `12.5%` (`1-25-6`) | — | `9.8` | `Wandering Spirit` `R Auto` fuels opponent hand! | Diagnostic |
| `w5-zl0-subjugate-manipulate-merchant-lock` | **0-Loyalty Zal Unturned:** `ZL029` Subjugate (`T+2`), `ZL030` Manipulate (`T+2`), `ZL005` Merchant | `0.0%` (`0-32-0`) | — | `7.1` | `T+2` (`3` cards!) empties hand for `0` board presence | Diagnostic |

*(\*`81.3%` Top-8 on `CN3/SR1` was recorded before replacing `CN019` with `CN011 Time Siphon` + 4th `Prism`, which improved Core-15 from `88.3%` → `90.0%` with `0` draws.)*

---

## 4. Six Key Replay Autopsy Diagnoses & Cycle 4 Resolution

### Autopsy 1 — Human-Style `2`-Starter Pure `GH L4` (`45.0%` Core-15, `25.0%` Top-8, `2-2` vs `Even Kingdom`)
- **What `gen-042`/`gen-043` proved:** Cutting free `0`-cost bodies from `12` down to **`2`** (`2x Failed Merge`) **increased** Pure `GH L4` performance (`38.3%` → `44.2%` in `GH-W4 #1` → **`45.0%` Core-15 / `25.0%` Top-8** in `GH-W5 #12`). On Turn 1 with zero `0`-cost cards drawn, the bot converts redundant late drops into `GHR01` Husks, deploys `Queen Beever` / `Rotting Refuse` / `Cacupine`, uses `Amorphous Mass` to re-trigger `Slimalgae` / `Consumption Cube` / `Beever` `(Play)` effects, and closes with `Ultimate Lifeform` (`6/7` cleave or `+2/+2` Gene aura).
- **Remaining Pure `GH L4` Card-Pool Bottleneck:** `GH019 Queen Beever` (`1/3`, `region: Front`) is forced to sit in `Front`, where Top-8 S/A decks snipe it via `Wizard` (`3 DMG`), `Zapper` (`3 DMG`), or `Crossbowman` (`2 DMG` + ping). Adding `Jelleagle` + `Consumption Cube` (`GH-W5 #12`) doubled Pure `GH L4`'s Top-8 win rate (`12.5%` → **`25.0%`**) and split `2-2` with `Even Kingdom`.

### Autopsy 2 — `SR027 Enshroud (Hand) + SR028 Reconstitute` Late-Game Scale (`22.5%` → `45.8%` on `gen-043`!)
- **Cycle 3 Bug Caught & Fixed in Cycle 4 (`fefb544`):** On `gen-042`, `SR-W4 #7` cast `Enshroud` onto the board in Regroup (`R`) with `0` MP by obliterating its last `Overload` (`OB1`), locking itself at `Hand(0)` under Sorcerers `[L3]`. Once Cycle 4 taught the bot to hold `Enshroud` for `(Hand)` Combat fogs and protect draw spells from `OB1`, **`SR-W4 #7` doubled from `22.5%` → `45.8%` Core-15 WR (`AvgT=11.4` turns)** and went **`3-1` vs `Even Kingdom`** (`2-2` vs `Andrea's Even Kingdom`)!

### Autopsy 3 — `Arena Ramp` (`AR019 Desperation Dinosaur`) & `"Tired"` `Beverage Distributor` Breakthrough
- **Cycle 3 Bug Caught & Fixed in Cycle 4 (`fefb544`):** On `gen-042`, `Arena Ramp` reached `12 Boos` with `3x Desperation Dinosaur` in hand and passed `G` & `R` due to 1-ply self-wipe penalty + `+52.8` unspent-Boo hoarding evaluation, plus opponent-turn `CHEER`/`BOO` tie-breaking defaulting 100% to `CHEER`. Cycle 4 fixed both (`botLab.test.ts` regression verified).
- **Deckbuilding Breakthrough (`AR022 Beverage Distributor`):** Previously `0`-deck `AR022 Beverage Distributor` (`+2 Cheers` whenever a `"Tired"` card is Sidelined or unexhausted) turned out to be one of Arena's strongest mid/late-game engines when paired with cross-faction `"Tired"` minions (`AR018 Tired Combatant` + `CN017 Tired Acolyte` in **`AR2/CN2`, `76.7%` Core-15 / `8-0` vs `Even Kingdom`**, or `RA004 Tired Mason` in **`AR3/RA1`, `58.3%` Core-15 @ `12.7` turns**).

### Autopsy 4 — Why `RA2` Hybrids (`68.3%`) Crush While Pure `RA L4` (`30.4%`) Struggles
- Cycle 4 fixed `RA005 Immortal Mausoleum` eating its own Front blocker. Even with clean play, Pure `RA L3–L4` suffers from two card-pool constraints:
  1. Nearly every native Reanimate target is **`1 HP`** (`Rune-Carved Cadaver 3/1`, `Ancient Archer 1/1`, `Skeletal Scholar 1/1`, `Cursed Ritualist 1/1`, `Magic-Hungry Haunt 2/1`), getting swept effortlessly by `Firestorm`, `Mage`, `Drone Cannon`, and `Crossbowman`.
  2. Previously `0`-deck `RA022 Wandering Spirit` (`0/5`, `R (Auto): Draw 1, and your opponent Returns 1 to their hand`) actively hands midrange opponents free graveyard recursion every turn!
- Conversely, **`RA2/MC2` (`68.3%` Core-15 / `57.8%` Top-8)** exploits `RAR01 [L2]` (`Living` on all non-RA minions) to draw cards while burying `5/5 MC017 Zapper`, then reanimates `Zapper` for **`0M/0P`** via `RA014 Embalmed King`!

### Autopsy 5 — `CN019 Accelerate` (`DUR 0`) ↔ `CN020 Decelerate` (`DUR 0`) Multi-Card `0-DUR` Engine Loop
- **Exact Engine Trace (`scratch/trace_cn7_action_cap.ts` + `src/engine/phases.ts:405–447`):**
  1. `CN019 Accelerate` (`Past, DUR 0`) and its reverse face `CN020 Decelerate` (`Future, DUR 0`) both have printed `DUR = 0`, while `CNR01` states: *"Whenever one of your Chronites cards would be destroyed due to having 0 DUR, it is instead Aged or Reverted (such that it flips over to its reverse side)"*.
  2. When `CN019 Accelerate` is checked for `0-DUR` destruction alongside **at least one other `0-DUR` Chronites card** (`chroniteFlips.length >= 2`), `resolveZeroDurForPlayer` opens `"0-DUR Chronites Flip Order"` and pushes `CONTINUE_ZERO_DUR` onto `resolutionQueue`.
  3. Selecting `Flip Accelerate` Ages `CN019 Accelerate (DUR 0)` into `CN020 Decelerate (DUR 0)` with a fresh board `instanceId`.
  4. `CONTINUE_ZERO_DUR` (`src/engine/stack.ts:720`) then calls `resolveZeroDurForPlayer` **from scratch** without tracking which cards already flipped during that `0-DUR` destruction check — seeing `Decelerate (DUR 0)` + the second `0-DUR` Chronite card (`>= 2` again!) and flipping `Decelerate ↔ Accelerate` `2,600` times on the exact same turn until `ACTION_CAP`! Handed off to Track 2 to fix `resolveZeroDurForPlayer` / `CONTINUE_ZERO_DUR` so each `0-DUR` check flips a card at most once.

### Autopsy 6 — Full 20-Card `0`-Deck Audit Summary (`270/270` Catalog Coverage Achieved)
- **Breakout Hidden Gems (`>=50%` Core-15 WR once built properly):** `AR022 Beverage Distributor` (`76.7%` / `58.3%`), `CN003 Extend/Contract` (`90.0%` / `58.3%`), `CN031 Chronite Prism` (`90.0%` / `58.3%`), `CN055 Expand` (`58.3%`), `SR023 Reforger` (`50.8%`), `SR019 Reset` (`50.8%`), `SR017 Puppeted Golem` (`50.8%`), and `GH006 Jelleagle` (`45.0%` in `2`-starter Pure `GH L4` / `41.7%` in `GH2/AR2`).
- **Confirmed Weak / Under-Tuned Cards Needing Patch Attention:** `CN019 Accelerate` (`DUR 0` `[L4]` loop Bug), `SR013 Numb` & `SR015 Lockdown` (`15.6%` pre-Patch-1 baseline), `RA022 Wandering Spirit` (symmetrical `R Auto` gifts opponent Discard recursion), `RA020 Lonely Visage` (`B1` `1/4` vanilla), `GH008 Persistent Plague` (`A1` + requires completely empty own Front), and `ZL029 Subjugate` / `ZL030 Manipulate` (`T+2` = `3–5` cards from hand for `0` board presence).
