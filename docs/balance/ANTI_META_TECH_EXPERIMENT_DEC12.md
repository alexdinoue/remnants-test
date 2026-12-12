# Anti-Meta Tech Swaps vs. Dedicated Anti-S Counter-Decks (Dec 12 Experiment)

> **Benchmark Setup:** **396 symmetric-seed `champion` (`Gen-030`) games** (`0` anomalies; `2` P1 + `2` P2 games per matchup on identical RNG seeds so Baseline vs. Tech comparisons are strictly apples-to-apples).
> - **S-Tier Outlier Pool (4 opponents, 16 games/deck):** `Full Machines` (`MC L4`), `Wacky #4: Zero-Attack Firewall/Infiltrator/Cannon Fortress` (`MC3/KG1`), `Kingdom Chronites` (`KG2/CN2`), and `Andrea's Even Kingdom` (`KG L4`).
> - **A/B-Tier Peer Pool (5 opponents, 20 games/deck):** `Agro Arena Kingdom` (`AR3/KG1`), `Full Chronites` (`CN L4`), `Minion Sorcs` (`SR L4`), `AR L4: Solo Champion, Give Prize & Encore`, and `Hybrid CN2/GH2: Future Flatten & Bio-Collector`.

---

## 1. Question A: Do 6–8 Card Tech Swaps Lift A/B Decks vs. S-Tier Without Hurting Peer Matchups?

**Result: YES (`3 / 3` matched pairs gained both vs. S-Outliers AND Overall; `2 / 3` gained vs. Peers too!).**

| Deck Pair | Tech Package Swapped In | vs. S-Outliers (16g) | vs. A/B Peers (20g) | Overall WR (36g) | Highlights |
|---|---|---:|---:|---:|---|
| **1A. Agro Arena Kingdom (Base)** | *(Canonical CSV list)* | `18.8%` (`3–13`) | `75.0%` (`15–5`) | **50.0%** | `2–2` vs Even KG, `1–3` vs KG/CN, `0–8` vs MC |
| **1B. Agro Arena Kingdom [TECH]** | `+3x AR012 Maneater, +2x KG015 Palisade, +2x GH029 Fodder` | **`25.0%`** (`4–12`, **`+6.2%`**) | **`80.0%`** (`16–4`, **`+5.0%`**) | **55.6%** (**`+5.6%`**) | Broke `MC3/KG1` Pacifist Fortress (`1–3`, stretching games `7T → 12.8T`) & `4–0` vs CN2/GH2 |
| **2A. SR L4 Construct Artillery (Base)** | *(Canonical theorycraft list)* | `0.0%` (`0–16`) | `65.0%` (`13–7`) | **36.1%** | Shut out `0–16` across all 4 S-tier decks |
| **2B. SR L4 Construct Artillery [TECH]** | `+3x SR018 Deconstructor, +2x SR020 Inhibitor, +2x SR010 Mimic` | **`18.8%`** (`3–13`, **`+18.8%`**) | `60.0%` (`12–8`, `-5.0%`) | **41.7%** (**`+5.6%`**) | Split **`2–2` vs Even Kingdom** & took `1–3` off `MC3/KG1` Fortress while going `4–0` vs AR L4 |
| **3A. Full Chronites (Base)** | *(Canonical CSV list)* | `12.5%` (`2–14`) | `60.0%` (`12–8`) | **38.9%** | `1–3` vs KG/CN, `1–3` vs Even KG, `0–8` vs MC |
| **3B. Full Chronites [TECH]** | `4x CN035 Spell Hunter (+2), +3x CN013 Send Forward, +3x GH029 Fodder` | **`18.8%`** (`3–13`, **`+6.3%`**) | **`70.0%`** (`14–6`, **`+10.0%`**) | **47.2%** (**`+8.3%`**) | Went **`2–2` even against `#1` `Kingdom Chronites`** and `4–0` vs both `Minion Sorcs` & `AR L4` |

---

## 2. Question B: Can Dedicated "Anti-S" Counter-Decks Thrive?

We tested **two distinct philosophies** of dedicated Anti-S deckbuilding on the exact same 9-opponent matrix:
1. **Pure Reactive "Hate Piles"** (`Anti-S #1..#3` — packing maximum reactive answers without an L3/L4 draw + closing clock).
2. **Proactive-Spine Counter-Decks** (`Anti-S #4` & `Anti-S #5` — pairing heavy anti-meta tech with a proactive L3/L4 closing engine).

| Build Philosophy | Deck Name | Loyalty | Key Anti-Meta Package | vs. S-Outliers (16g) | vs. A/B Peers (20g) | Overall WR (36g) |
|---|---|---|---|---:|---:|---:|
| **Reactive Hate-Pile** | `Anti-S #1: Sapper & Maneater Demolition Pit` | `AR2 / KG2` | `4x Sapper, 4x Maneater, 4x Mage, 4x Palisade` | `0.0%` (`0–16`) | `30.0%` (`6–14`) | **16.7%** |
| **Pure Spell-Only Control** | `Anti-S #2: Deconstructor, Inhibitor & Mimic Ward` | `Sorcerers L4` | `4x Deconstructor, 4x Inhibitor, 3x Mimic, 3x Reset, 4x Implode` | `0.0%` (`0–16`) | `5.0%` (`1–19`) | **2.8%** |
| **Reactive Toolbox** | `Anti-S #3: Demolitionist & Refuse Toolbox` | `Reanimators L4` | `3x Returned Demolitionist, 2x Haunt, 4x Fodder, 3x Rotting Refuse` | `12.5%` (`2–14`) | `7.5%` (`1–18–1`) | **9.7%** *(split `2–2` vs Even KG!)* |
| **Proactive Anti-S Breaker** | **`Anti-S #4: Sapper, Mage & Palisade Siege-Breaker`** | **`Kingdom L4`** | `4x KG019 Sapper, 4x KG022 Mage, 3x KG015 Palisade, 4x Fireball, 3x Counter` | **`43.8%` (`7–9`)** | **`90.0%` (`18–2`)** | **69.4%** (`6.9T`) |
| **Proactive Anti-S Hunter** | **`Anti-S #5: 4x Maneater, Palisade & Clowns Swarm-Hunter`** | **`Arena L3 / KG L1`** | `4x AR012 Maneater, 3x AR026 Spoilsport, 3x KG015 Palisade, 3x Give Prize, 4x Fodder` | **`37.5%` (`6–10`)** | **`90.0%` (`18–2`)** | **66.7%** (`8.7T`) |

---

## 3. Three Huge Designer Takeaways from the 396 Games

1. **`Even Kingdom` and `Kingdom L2 / Chronites L2` ARE Counterable via Deckbuilding Right Now (Zero Card Nerfs Required First!):**
   - `Anti-S #4` (`KG L4 Sapper/Mage/Palisade`) **swept `Even Kingdom` `4–0`** and **split `2–2` with `#1` `Kingdom Chronites`** while dominating A/B peers `18–2` (`90%`).
   - `Anti-S #5` (`AR3/KG1 4x Maneater + Spoilsport + Give Prize`) **beat `Even Kingdom` `3–1`**, **split `2–2` with `Kingdom Chronites`**, and **stole `1` game (`1–3`) off `Full Machines`**, also going `18–2` (`90%`) vs. peers!
   - Even `Anti-S #3` (`Reanimators L4 + Fodder/Rotting Refuse/Demolitionist`) and `Teched SR L4` both **split `2–2` (`50%`) against `Even Kingdom`**!
2. **`Full Machines` Went `35W–1L` (`97.2%`) Across All 9 Tested Decks — Confirming It Is the Sole Un-Techable Outlier:**
   - Even against decks packing `4x KG019 Sapper`, `4x AR012 Maneater`, `4x SR018 Deconstructor`, `4x SR020 Inhibitor`, and `3–4x KG015 Palisade`, `Full Machines` dropped only **1 single game out of 36** (to `4x Maneater` + `Give Prize`). Its Turn 1–4 multi-engine snowball outpaces current single-card tech answers, confirming that surgical light trims on Machines' early force-win pieces (`docs/balance/THEORYCRAFT_BALANCE_SKETCHES_DEC12.md`) are well-justified.
3. **Pure Reactive "No-Attacker" Piles Fail (Good for Anti-Stall!), While `Spell-Only Sorcerers` Genuinely Needs a Front-Survival / Sweep Spell (`SR015` Lockdown Rework):**
   - The fact that pure reactive hate-piles (`Anti-S #1..#3`) lost badly is actually **great news** for your digital design goal (*"without too many decks that stall forever becoming dominant"*): Remnants' `DUR` and economy rules naturally reward decks with an active closing clock.
   - At the same time, `Anti-S #2` (`Spell Sorcs L4` at `2.8%` WR, dying in `3.3–6.3` turns) confirms two things: **(a)** the current bot does not yet pilot `SR010 Mimic`, `SR018 Deconstructor` building snipes, or `SR019 Reset` properly (covered in `docs/balance/BOT_COACHING_BRIEF_DEC12.md`), AND **(b)** reworking `SR015 Lockdown` into an anti-rush Spell-Mage stabilizer (`docs/balance/THEORYCRAFT_BALANCE_SKETCHES_DEC12.md`) will give thematic Spell-Sorcerers a real bridge into Turn 6–9.
