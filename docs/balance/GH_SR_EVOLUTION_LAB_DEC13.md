# Gene Hunters & Sorcerers Multi-Cycle Deck & Bot Evolution Lab (Dec 13)

> **Campaign Scope:** Zero card stat or rule edits (`src/data/raw/seedTabs.json` untouched). Pure iterative **Deckbuilding + Turn-by-Turn Replay Autopsy + Bot Lab Heuristic & Genome Evolution** across **3 Deck Waves (`34` new 40-card GH & SR builds)** and **2 Bot Evolution Cycles (`Gen-030 -> Gen-032 -> Gen-035`)**, totaling **2,800+ simulated matches (`0` engine/invariant errors)**.

---

## 1. Executive Summary

Before deciding final card-number adjustments, we tested how high **Gene Hunters (`GH`)** and **Sorcerers (`SR`)**—especially thematic **Spell-based Sorcerers** and **Pure L4 / Hybrid Gene Hunters**—could climb strictly through smarter AI play and tighter 40-card deck construction against the un-nerfed meta.

### Headline Progression (`Gen-030` Pre-Campaign vs. `Gen-035` Post-Cycle-2)

| Faction / Archetype Niche | Original Core Deck (`Gen-035` Core-15 WR / Pre-Campaign) | Best Evolved Campaign Deck (`Gen-035` Core-15 WR) | Top-8 S/A Gauntlet WR | Net Gain & Takeaway |
| :--- | :--- | :--- | :---: | :--- |
| **Pure Spell-Heavy `SR L4` (`20–22` Spells)** | `Hand Destruction Sorcs`: **`2.7%`** (`12.5%` pre) | **`SR L4: 20-Spell Overload, Mimic & Construct Arcana`** (#54): **`45.8%`** (`27-32-1`)<br>*Runner-up:* `22-Spell Artillery`: **`43.3%`** (`25-33-2`) | **`28.1%`** *(up 9x from `3.1%` in W1!)* | **Solved!** Adding `0-MP` `Inept Follower`, `Mana Battery`, `Deconstructor`, `Overload`, and `Immortal Construct` turns 50%-Spell Sorcerers into a competitive B+/A-tier deck with zero Turn-40 stalls. |
| **Tempo-Spell `SR L4` (`15` Spells)** | `Minion Sorcs`: **`55.4%`** (`51.8%` pre) | **`SR L4: 15-Spell Overload, Siphon, Wraith & Construct`** (#55): **`71.7%`** (`43-17-0`) | **`46.9%–53.1%`** | **S-Tier!** `4x Overload` + `Siphon` + `Sap Mana` + `Implode` + `Conjure` backing `Construct` & `Wraith` suffers **zero losing matchups outside Machines**. |
| **Sorcerers `L2/L2` & `L3/L1` Hybrids** | *(None in Core 15)* | **`Hybrid SR2/KG2: Fireball, Mage, Crossbowman & Conjure`** (#59): **`73.3%`** (`44-16-0`)<br>**`Hybrid SR2/AR2: Maneater, Enforcer, Wraith & Conjure`** (#60): **`72.5%`** (`43-16-1`)<br>**`Hybrid SR3/KG1: Palisade, Battery, Wraith & Spells`** (#61): **`56.7%`** (`34-26-0`) | **`46.9%`** (`SR2/KG2`)<br>**`50.0%`** (`SR2/AR2`)<br>**`34.4%`** (`SR3/KG1`) | **Three new A/S-Tier Sorcerer hybrids!** `SR2/KG2` goes **`7-1` combined vs `Even Kingdom`**, while `SR2/AR2` tutors `Maneater` via `SRR01 [L2] GS`. |
| **Gene Hunters `L3/X1` & `L2/X2` Hybrids** | *(None in Core 15)* | **`Hybrid GH3/SR1: Queen Beever, Deconstructor & Siphon Splice`** (#56): **`45.8%`** (`26-31-3`, `AvgT=12.5`)<br>**`Hybrid GH2/KG2: Crossbowman, Sapper & Fungus Hunters`** (#57): **`42.5%`** (`25-34-1`)<br>**`Hybrid GH3/KG1: Queen Beever, Palisade & Royal Fungus`** (#58): **`35.8%`** (`21-38-1`) | **`34.4%`** (`GH3/SR1`)<br>**`28.1%`** (`GH2/KG2`)<br>**`34.4%`** (`GH3/KG1`) | **Validates `GHR01`'s cross-faction design!** `GH3/SR1` splits **`2-2` vs #1 boss `Drone Spam`** and wins long digital attrition games (`12.5` turns) cleanly. |
| **100%-Pure `GH L4` (`GHR01` No-`[L2]/[L4]` Rule Test)** | `Full Gene Hunters`: **`16.1%`** (`21.4%` pre) | **`GH L4: Pure Cacupine, Queen Beever & Researcher Apex`** (#52): **`38.3%`** (`22-36-2`) | **`18.8%`** *(doubled from `9.4%`!)* | **>2.3x WR over `Full Gene Hunters`!** `12` zero-cost starters (`Fodder`, `Bio Gel`, `Failed Merge`) + `Cacupine` thorns + `Queen Beever` Husk generation makes 100%-GH L4 viable without `[L4]` faction rules. |
| **`GH L4` `Gene Converter` Engine** | `Gene Converter Heaven` (+Zal): **`14.3%`** (`17.9%` pre) | **`GH L4: Gene Converter Zero-Cost LR0 Swarm`** (#53, No-Zal): **`31.7%`** (`18-40-2`) | **`12.5%`** *(4x over `3.1%` in W2!)* | **>2.2x WR over `Gene Converter Heaven`!** Dropping the 6-card `+Zal` tax for `14` zero-cost off-faction `LR0` fighters turns every free `2/1` or `1/2` drop into a `Gene Converter` cantrip. |

---

## 2. Bot Evolution & Replay-Autopsy Breakthroughs (`Gen-030 -> Gen-032 -> Gen-035`)

Working in lockstep with **Track 1 (Bot Lab)**, we ran turn-by-turn decision traces on losing GH and SR replays after Wave 1 and Wave 2. Together we uncovered and fixed **10 concrete bot failure modes**, propelling the promoted `champion` genome from **`1465.2` Elo (`Gen-030`) -> `1512.5` Elo (`Gen-032`, Cycle 1) -> `1529.2` Elo (`Gen-035`, Cycle 2; `76.3%` WR vs `heuristic`)**:

### Cycle 1 Fixes (`05e5706` — `gen-032` Promoted, `+47.3` Elo, `-22.6%` Dead-Ends)
1. **Anti-Drone-Spam Target Prioritization:** Taught combat and removal evaluators Alex's rule—ignore `0/4` passive `Drone Cannon` shells while `0/2` `Collector` engines and `1/1` `Drones` can be cleared first.
2. **`SR025 Overload` `0% -> 90%+` Activation Unlock:** Previously, `Overload` (`S Exh: Obliterate self -> Draw 2`) had a **`0.0%` activation rate** across 14 board turns because its static board value (`~14.8`) exceeded `2` drawn cards (`~9.1`). Discounting one-shot self-obliterate draw spells on board immediately unlocked `Overload` (`62%–65%` Played WR!).
3. **Sorcerers Sub-Threshold MP Lockout Cure (`SRR01`):** `SRR01` only allows `ATTACH_MP_BATCH` onto a Sorcerers card with **`0` attached MP**. The bot previously attached `1` MP onto `Drain 2–5` spells (`Conjure`, `Inhibitor`, `Sap Mana`, `Dispel`, `Implode`), permanently locking them out of batch-attaching for the rest of the game, while falsely hoarding `5` MP on untransformed Back-row `Mimic`.
4. **Spell-Hand Preservation & Early `Mimic` Copy Threshold:** Stopped Turn-1 over-conversion of unique core spells into MP once `>= 3` recoverable MP existed, prioritized `3 MP -> Draw 1` when `faceupCount === 0`, and allowed `Mimic` to copy `1/2`–`2/1` Front units when controlling `0` attackers.
5. **GH Primary On-Field Engine Anti-Cannibalization:** Stopped `PLAY_FROM_HAND_ABSORB` from eating live `Gene Converter` and `Roaming Researcher` engines merely because their secondary `Gene:` text scored `+4.8`.
6. **GH Empty-Hand `Hand -> Husk` Death-Spiral Guard + 2-Ply Penalty Weighting:** Prevented converting the final playable card in hand into a `0/1` Husk and fixed a 2-ply blending dilution that had shrunk Ply-1 tactical guards by `88%`.

### Cycle 2 Fixes (`0c02d66` — `gen-035` Promoted, `1529.2` Elo, `-14.3%` Further Dead-End Cut)
7. **Universal Incidental `LR0` Cross-Faction Self-Sabotage Guard (`playerWantsSorcererMp`, `playerWantsArenaCrowds`, `playerWantsGeneHusks`):** Splashing `0`-cost `LR0` starters (`AR025 Opening Combatant`, `SR030 Inept Follower`, `GH029 Fodder`) dynamically unlocks `LR0` faction rules. Previously, non-Arena GH decks used `Arena LR0` to Sideline their own `Gene Converter` into useless Crowd Members, and non-Sorcerer GH decks flipped `Anomaly α` into dead MP! Gating `LR0` conversions on actual deck demand cured cross-faction `LR0` splashes completely.
8. **Pure `GH L4` Empty-`Bio Gel` & Heavy-`A1/A2` Horizon Unlock:** Track 1 discovered that `GH030 Bio Gel`'s `boardEngineBonus: 4.4` had flagged even **empty** (`absorbedCards.length === 0`) `Bio Gel` as a protected primary engine (`-42` prompt penalty to Absorb!), causing Pure `GH L4` to pass Turns 1–2 with `2` empty `Bio Gels` and `6` `A1`/`A2` cards in hand. Treating empty textless `0`-cost units as expendable Absorb starters (while keeping `+36` protection once hosting active Genes) plus a 1st-Husk 3-ply bridge doubled Pure `GH L4` win rates.
9. **`Gene Converter` First-Play Sequencing & Front-Cover Discipline:** Sequenced `Gene Converter` to Back row *before* `0`-cost non-GH starters so every subsequent `0`-cost `LR0` card draws a card, while guarding against sacrificing the sole Front blocker against `>= 3` ready enemy ATK.
10. **Sorcerers `Conjure` (`Drain 3 -> Draw 2`) Dominance, Strict Sub-Threshold Ban Even With `Mana Battery`, & Turn 1–3 Last-Front-Blocker Keep:** Kept `Drain K >= 2` cards strictly at `0` or `>= K` attached MP even while `Mana Battery` is alive (preventing bricked `1-MP` `Conjures` if `Battery` dies), prioritized `Attach 3 -> Conjure Draw 2` ahead of `3 MP -> Draw 1`, and forbade converting the sole Front blocker in hand into MP on Turns 1–3.

---

## 3. Full 15-Deck Core Meta Validation Matrix (`gen-035` Champion)

Each deck below was tested across **`56–60` symmetric-seed games** (`4` games per opponent: 2 seeds x P1/P2 seats) against the canonical **15-Deck Core Playtest Roster** (`Even Kingdom`, `Andrea's Even Kingdom`, `Drone Spam`, `Full Machines`, `Kingdom Chronites`, `Agro Arena Kingdom`, `Arena Ramp`, `Full Chronites`, `Minion Sorcs`, `Hand Destruction Sorcs`, `Full Reanimators`, `Reanimator Magic Tricks`, `Full Zal`, `Full Gene Hunters`, `Gene Converter Heaven`).

### A. Sorcerers Validation Results

| Deck (`*` = Bundled in `data/playtest-decks.csv`) | Loyalty | Spells | Core-15 WR (`W-L-D`) | Avg Turns | Notable Matchups vs. Core Meta (`gen-035`) |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **`Hybrid SR2/KG2: Fireball, Mage, Crossbowman & Conjure`*** (#59) | `KG2 / SR2` | `11` | **`73.3%`** (`44-16-0`) | `7.6` | **`3-1` Even Kingdom**, **`4-0` Andrea's Even KG**, `2-2` KG/CN, `2-2` Agro AR/KG, `3-1` Minion Sorcs, `1-3` Drone Spam, `1-3` Full Machines |
| **`Hybrid SR2/AR2: Maneater, Enforcer, Wraith & Conjure`*** (#60) | `SR2 / AR2` | `7` | **`72.5%`** (`43-16-1`) | `9.2` | **`2-2` Even Kingdom**, **`3-1` Andrea's Even KG**, `2-2` KG/CN, `2-2` Agro AR/KG, `4-0` Arena Ramp, `1-3` Drone Spam, `1-3` Full Machines |
| **`SR L4: 15-Spell Overload, Siphon, Wraith & Construct`*** (#55) | `SR4` | **`15`** | **`71.7%`** (`43-17-0`) | `9.2` | **`2-2` Even Kingdom**, **`2-2` Andrea's Even KG**, `2-2` KG/CN, **`3-1` Agro AR/KG**, **`3-1` Full Chronites**, `3-1` Minion Sorcs, `1-3` Drone Spam |
| `SR-W2 #3: Overload, Deconstructor, Wraith & Construct Tempo` | `SR4` | `9` | **`69.2%`** (`41-18-1`) | `9.3` | **`3-1` Agro AR/KG**, `2-2` KG/CN, `2-2` Andrea's Even KG, `4-0` Arena Ramp, `1-3` Drone Spam |
| **`Hybrid SR3/KG1: Palisade, Mana Battery, Wraith & Spells`*** (#61) | `SR3 / KG1` | `11` | **`56.7%`** (`34-26-0`) | `9.5` | `2-2` Andrea's Even KG, `2-2` Full Chronites, `2-2` Minion Sorcs, `4-0` Arena Ramp, `1-3` Drone Spam, `1-3` Full Machines |
| `Minion Sorcs` *(Original Core #5)* | `SR4` | `11` | **`55.4%`** (`31-25-0`) | `9.3` | Up from `51.8%` pre-campaign; `2-2` Andrea's Even KG, `1-3` Full Machines, `4-0` Arena Ramp |
| **`SR L4: 20-Spell Overload, Mimic & Construct Arcana`*** (#54) | `SR4` | **`20`** | **`45.8%`** (`27-32-1`) | `9.7` | **`3-1` Andrea's Even KG**, **`3-1` Arena Ramp**, **`3-1` Full Zal**, `1-3` Agro AR/KG, `4-0` Reanimator Magic Tricks |
| `SR-W2 #1: 22-Spell Overload, Implode & Construct Artillery` | `SR4` | **`22`** | **`43.3%`** (`25-33-2`) | `10.4` | **`2-2` Even Kingdom**, **`2-2` Minion Sorcs**, **`3-1` Full Reanimators**, **`3-1` Arena Ramp** |
| `Hand Destruction Sorcs` *(Original Core #6, +Zal)* | `SR4 + Zal` | `25` | **`2.7%`** (`1-54-1`) | `7.9` | Structural decklist flaw: `0` proactive Front minions (`4x 0/4 Mana Battery` only) + 6-card `+Zal` start gets overrun on Turns 3–5. |

### B. Gene Hunters Validation Results

| Deck (`*` = Bundled in `data/playtest-decks.csv`) | Loyalty | Core-15 WR (`W-L-D`) | Avg Turns | Notable Matchups vs. Core Meta (`gen-035`) |
| :--- | :---: | :---: | :---: | :--- |
| **`Hybrid GH3/SR1: Queen Beever, Deconstructor & Siphon Splice`*** (#56) | `GH3 / SR1` | **`45.8%`** (`26-31-3`) | `12.5` | **`2-2` vs `Drone Spam` (!)**, **`3-1` Arena Ramp**, **`2-1-1` Full Reanimators**, `4-0` Reanimator Magic Tricks, `3-0-1` Full Zal |
| **`Hybrid GH2/KG2: Crossbowman, Sapper & Fungus Hunters`*** (#57) | `KG2 / GH2` | **`42.5%`** (`25-34-1`) | `8.7` | **`1-3` Even Kingdom**, **`1-3` Andrea's Even KG**, **`1-3` KG/CN**, `2-2` Full Reanimators, `4-0` Reanimator Magic Tricks, `3-0-1` Full Zal |
| **`GH L4: Pure Cacupine, Queen Beever & Researcher Apex`*** (#52) | `GH4` *(100% GH)* | **`38.3%`** (`22-36-2`) | `9.1` | **`3-1` Full Reanimators**, **`2-2` Arena Ramp**, `2-2` Reanimator Magic Tricks, **`1-3` Even Kingdom**, **`1-3` Minion Sorcs**, **`1-3` Full Chronites** |
| **`Hybrid GH3/KG1: Queen Beever, Palisade & Royal Fungus`*** (#58) | `GH3 / KG1` | **`35.8%`** (`21-38-1`) | `10.6` | **`1-3` Drone Spam**, **`1-3` Andrea's Even KG**, **`2-2` Arena Ramp**, `4-0` Reanimator Magic Tricks (`2-2` vs `KG/CN` in Top-8 seed set!) |
| `GH-W3 #4: Maneater, Cacupine, Fungus & Raptortoise Pit-Bio` | `GH2 / AR2` | **`33.3%`** (`19-39-2`) | `9.1` | **`3-1` Full Reanimators**, `3-1` Reanimator Magic Tricks, `1-3` Minion Sorcs, `1-3` Arena Ramp |
| **`GH L4: Gene Converter Zero-Cost LR0 Swarm`*** (#53) | `GH4` *(No-Zal)* | **`31.7%`** (`18-40-2`) | `8.8` | **`2-2` Minion Sorcs**, **`1-3` Even Kingdom**, **`3-1` Reanimator Magic Tricks**, **`4-0` Gene Converter Heaven** (`1-3` vs `Drone Spam`, `Full Machines` & `KG/CN` in Top-8 seed set!) |
| `Full Gene Hunters` *(Original Core #15)* | `GH4` | **`16.1%`** (`8-46-2`) | `11.0` | Structural decklist bottleneck: 15-card 2-copy spread with only `2x Fodder` (`0x Bio Gel`, `2x Failed Merge`) bricks early `A1`/`A2` turns. |
| `Gene Converter Heaven` *(Original Core #2, +Zal)* | `GH4 + Zal` | **`14.3%`** (`8-48-0`) | `7.3` | 6-card `L4 + Zal` opening hand + `T=1` Zal costs starve `Gene Converter (A2)` of Turn-1 `0`-cost Absorb bodies. |

---

## 4. Card-Level Design Insights & Implications for Balance Patch 1

1. **Why Gene Hunters Needed `Queen Beever` + `10–14` Zero-Cost Starters + `Cacupine` (Not `[L4]` Faction Rules):**
   - Alex's lore decision that `GHR01` has **no `[L2]` or `[L4]` faction rules** works cleanly in practice once GH decks respect two structural ratios:
     1. **`10–14` zero-cost Turn-1 bodies** (`GH029 Fodder`, `GH030 Bio Gel`, `GH009 Failed Merge`, plus `AR030 Lost Crowd Member` / `SR030 Inept Follower` in `Gene Converter` builds) so `A1`/`A2` plays never burn hand size via `GENE_GR_HAND_TO_HUSK`.
     2. **`3–4x GH019 Queen Beever` (`42%–47%` Played WR in `GH3/KG1` & `GH3/SR1`)** to generate **2 free Husks per turn from the top of the deck**, feeding `Replicating Slimalgae` (`D Auto: Consume 1 -> Draw 1`) and `Carnivorous Fungus` without emptying the player's hand.
     3. **`GH023 Cacupine` (`A1` `1/3`, Start heal 3 + `Gene: When attacked, deal 1 damage to the attacker`)** was the #1 Played-WR card (`24%` vs Top-8, `96%` Play Rate) in 100%-Pure `GH L4`, giving `0/6` `Rotting Refuse` hosts real lethal thorns against `1/1` attackers.
2. **Why Thematic `20–22` Spell Sorcerers Works Now—And Why `SR013 Numb` / `SR015 Lockdown` Reworks Still Fit Perfectly:**
   - Pure Spell Sorcerers (`50%–55%` Spells) failed previously for three reasons: no `0-MP` Turn-1 Front speedbump (`SR030 Inept Follower` posted a **`72%–76%` Played WR** in `SR L4`!), `Overload` never firing (`0% -> 90%+`), and lacking a spell-fueled closer (`SR007 Immortal Construct`, **`68%–77%` Played WR**, + `SR010 Mimic`, **`58%` Played WR** in 20-Spell Sorcs).
   - Notice that **`20-Spell Sorcs` (`45.8%`)** still goes `0-4` against `Drone Spam` and `Full Machines` and `1-3` against `Agro Arena Kingdom`—the exact wide early-board matchups where our queued **Patch 1** utility reworks (`SR013 Numb` exhausting up to three `<= 1 HP` minions, and `SR015 Lockdown` `L3` canceling/locking key engine cards) help defensive Spell-Control Sorcerers *without* buffing `71%–73%` proactive `SR2/KG2`, `SR2/AR2`, or `Wraith/Golem` Tempo lists!
3. **Machines Remains the Primary Meta Ceiling Suppressor:**
   - Across all 17 validated GH and SR decks, **`Full Machines` and `Drone Spam` accounted for `45%–60%` of the losses suffered by top GH and SR lists** (for example, `15-Spell SR L4` went `43-10` = **`81.1%`** against the other 13 Core decks, and `1-7` against the two Machines decks; `GH3/SR1` went `2-2` vs `Drone Spam` and `0-4` vs `Full Machines`).
   - This confirms that applying our surgical **Balance Patch 1** trims (`MC004 Drone Cannon`, `MC013 Defender`, `MC002 Power Generator 1P`, `KG001 Firestorm` enemy-card-only + `Pay 1`, plus `SR013`/`SR015`/`SR004`) is the exact right next step when ready.

---

## 5. Bundled Roster Additions (`data/playtest-decks.csv` Rows `#52–#61`)

Ten distinct, non-overlapping breakout lists (`5 Gene Hunters` + `5 Sorcerers`) from Waves 2 & 3 have been added to `data/playtest-decks.csv` and baked into `src/data/raw/playtestDecks.json` (expanding the verified playtest catalog from `51 -> 61` decks):
- **`#52` `GH L4: Pure Cacupine, Queen Beever & Researcher Apex`** (`Pure L4`, `38.3%` Core-15 WR)
- **`#53` `GH L4: Gene Converter Zero-Cost LR0 Swarm`** (`Pure L4`, `31.7%` Core-15 WR)
- **`#54` `SR L4: 20-Spell Overload, Mimic & Construct Arcana`** (`Pure L4`, `45.8%` Core-15 WR)
- **`#55` `SR L4: 15-Spell Overload, Siphon, Wraith & Construct`** (`Pure L4`, `71.7%` Core-15 WR)
- **`#56` `Hybrid GH3/SR1: Queen Beever, Deconstructor & Siphon Splice`** (`Hybrid L2+`, `45.8%` Core-15 WR)
- **`#57` `Hybrid GH2/KG2: Crossbowman, Sapper & Fungus Hunters`** (`Hybrid L2+`, `42.5%` Core-15 WR)
- **`#58` `Hybrid GH3/KG1: Queen Beever, Palisade & Royal Fungus`** (`Hybrid L2+`, `35.8%` Core-15 WR)
- **`#59` `Hybrid SR2/KG2: Fireball, Mage, Crossbowman & Conjure`** (`Hybrid L2+`, `73.3%` Core-15 WR)
- **`#60` `Hybrid SR2/AR2: Maneater, Enforcer, Wraith & Conjure`** (`Hybrid L2+`, `72.5%` Core-15 WR)
- **`#61` `Hybrid SR3/KG1: Palisade, Mana Battery, Wraith & Spells`** (`Hybrid L2+`, `56.7%` Core-15 WR)
