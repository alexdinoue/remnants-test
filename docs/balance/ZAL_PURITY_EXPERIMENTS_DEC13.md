# `ZL003 Experiment: Purity` — Maximum-Abuse Benchmark & 15-Variant Redesign Matrix (Dec 13, 2026)

> **Status:** Read-only simulation & balance proposal (`ZL003` remains untouched in `src/data/raw/seedTabs.json` and `src/engine/` on `main` pending designer selection).
> **Companion Sync:** `ZL005 Zal Merchant` + Chronites `[L2]` dual-face play ruling (`handOwner` `[L2+]` lets the `Zal Merchant` user pick `Past` or `Future`, including forcing a `Future` play onto a `CN L2+` opponent) is live on `origin/main` @ `c7e3129` (`249/249` tests green).

---

## 1. Verbatim Current Printed Specification (`src/data/raw/seedTabs.json`)

- **`ZL003 Experiment: Purity`**
  - **Faction / Region / Type:** `Zal` · `Any` · `Unique All`
  - **Stats:** `Cost: T-1` · `ATK: 1` · `HP: 1` · `SPD: 1` · `DUR: 1`
  - **Verbatim Effects:**
    1. `GS (Deck, Hand): Reveal this card, then turn all Void Cards that were of L1 or lower back into their original cards and set them to be L0 for the rest of the game. You are now L0 to all factions`
    2. `(Auto): While this card is active, L2 and above cards and Void Cards can be played as effectless 1 ATK 1 HP Front minion cards for free`

---

## 2. Executive Summary — What Broke When We Stress-Tested `ZL003`?

Across **2,664 `champion` vs `champion` headless matches** (`744` baseline Core-15 & Top-8 games across 12 decks + `1,920` paired-seed games across **15 `ZL003` rule variants & combinations**), four distinct findings stood out:

1. **`ZLR01` (`L4 + Zal` = 6-card opening hand) successfully deters `L4` decks, NOT `< L4` decks (`3/1`, `2/2`, `1/1/1/1`, `0-Loyalty`):**
   - Putting `1x ZL003` into `L4 Even Kingdom` (`P6`) **dropped** its Core-15 win rate from `81.3%` down to **`56.7%`** (`40.6%` vs Top-8) because losing 1 starting card hurts proactive `L4` curves.
   - By contrast, **every `< L4` deck keeps a full `7`-card opening hand** (`ZLR01` has zero penalty below `L4`!).
2. **The `"1x Purity"` Free-Splash Exploit turns `3/1` and `2/2` shells into `81%–97%` meta-breakers without ever needing to draw or play `ZL003`:**
   - **`P1: CN3/SR1 + 1x Purity`** went **`96.7%` (`29-1-0`) vs Core-15** and **`81.3%` (`26-6-0`) vs the Top-8 S/A Gauntlet** (`4-0` vs `Full Machines`, `4-0` vs `Even Kingdom`, `4-0` vs `SR2/MC2`, `2-2` vs `Drone Spam`, **`AvgTurns = 5.0`**), playing `ZL003` itself in only 8 of 30 games.
   - **`P3: SR2/MC2 + 1x Purity`** went **`86.7%` (`26-4-0`) vs Core-15** and **`78.1%` (`25-7-0`) vs Top-8** (`4-0` vs `Full Machines`, `3-1` vs `Drone Spam`, `4-0` vs `Even Kingdom`).
   - **Why `1x Purity` is so explosive:** A single copy buried in a 40-card deck grants **Turn-1 `MCR01 S (Use): Create 1M and 4P` every turn for free** (immediately paying `100%` of the cost of splashed `4x MC003 Recycler [1M 2P]`, `3x MC023 Structure Sapper [1M 2P]`, and `2x MC022 Command Expansion [1M -> +1 Front/+1 Back slot]`), **plus `KGR01 LR0`** (free Turn-1 `KG028 Archer [LV1]` -> auto-level to `LV2` -> free Turn-2 `KG020 Scholar [LV2]`), **plus `CN057 Respawner [Cost 0]`** and **`SR018 Deconstructor [1MP]`**.
3. **Even nastier: `"L2 Faction Rules Only + Zero L2+ Cards"` (`P12: CN2/SR2 All-L1 7-Faction Rainbow`) hit `96.7%` Core-15 and `84.4%` (`27-5-0`) vs Top-8!**
   - Declaring `Chronites 2 / Sorcerers 2` purely for **`Sorcerers [L2] GS Tutor 1 card`** + **`Chronites [L2] +1 Draw/turn & Future L1 plays`** while running **36 elite `L1` cards across 5 factions + `4x ZL003`** beat `Full Machines` (`4-0`), `Drone Spam` (`3-1`), `SR2/MC2` (`4-0`), `KG2/CN2` (`4-0`), and `Even Kingdom` (`3-1`).
   - Even **`P9: 1/1/1/1 All-L1 Rainbow` (`KG1/SR1/MC1/CN1 + 4x Purity`)** hit **`93.3%` (`28-1-1`) vs Core-15** and **`71.9%` (`23-9-0`) vs Top-8**, whereas **Pure `0-Loyalty` (`P8: 4x Purity`)** landed right in healthy competitive territory at **`83.3%` Core-15 / `46.9%` (`15-16-1`) vs Top-8**!
4. **How the Redesign Variants Performed (`V1` through `V4F`):**
   - **`V1` (Hand / On-Draw Only, No Deck GS) *alone* is NOT enough:** It successfully kills `1x Purity` in Pure `0-Loyalty` (`P7` drops `50.0% -> 18.8%` while `4x Purity` `P8` holds **`43.8%`**), **but fails to stop `CN3/SR1 + 4x Purity` (`100.0%` Top-8!) or `CN2/SR2 All-L1 + 4x Purity` (`87.5%` Top-8!)** because `Sorcerers [L2] GS` literally tutors `ZL003` into the opening hand and `Chronites [L2]` `+1 Draw` finds `4x ZL003` `94%` of games while native `CN` cards discard temporary Void cards for `1CN` costs!
   - **`V2A/V2B/V2C` (Active-On-Board `L1` Unlock Only, `DUR 1 / 2 / 3`) hurts Pure `0-Loyalty` (`0%–18.8%`) way harder than Meta Hybrids (`50%–62.5%`):** When a `1-HP` `Unique` `Purity` dies to any `1-DMG` ping or `DUR` tick, `80%` of a `0-Loyalty` player's hand reverts to unplayable `Void Cards`, whereas a `3/1` or `2/2` meta hybrid keeps playing its 24 native cards. Moreover, at `DUR 1` (`V2A`), `Purity` ticks to `0 DUR` during next turn's `Start` Auto *before* `S (Use)`, so it can **never** grant a `Start` phase faction rule (`MCR01`) unless buffed to `DUR >= 2` (`V2B`).
   - **`V2D` (Self `L1`-Card Lock: Triggering Purity Voids/Locks Out Your Own `L2+` Cards) kills `SR2/MC2` (`87.5% -> 6.3%`), NOT `CN2/SR2 Zero-L2-Cards` (`93.8%`!):** Because `P12` runs zero `L2+` cards anyway, locking out `L2+` *cards* while leaving `L2+` *faction rules* active still leaves `P12` at `93.8%–100%`.
   - **Winners — Combining a Loyalty Gate with Hand/On-Draw (or `0-Loyalty` GS):**
     - **Option A (`V4A`: Hand/On-Draw Only + `No L2+ Declared Loyalties`):** Blocks `100%` of `2/2`, `3/1`, `L2 Rules-Only`, and `L4` abuse (`0%` trigger), trims `1/1/1/1` (`P9`) down from `71.9%` to **`50.0%` vs Top-8**, keeps `0-Loyalty 4x Purity` (`P8`) at **`43.8%` vs Top-8**, AND punishes `1x Purity` (`18.8%`) so decks must run `3–4x ZL003`.
     - **Option B (`V4E` / `V3B`: `0 Declared Factions` Gate, with either `Hand/On-Draw` [`V4E`] or `GS (Deck, Hand)` [`V3B`]):** Makes `Experiment: Purity` the signature build-around of **Pure `0-Loyalty` Zal Rainbow** (matching `ZL010 Zal Noble`'s `"if you have no declared factions"` clause), where `4x Purity` (`P8`) sits at a dead-even **`43.8%–50.0%` vs Top-8 S/A decks** (`83.3%` vs Core-15) and every declared-faction shell (`1/1/1/1`, `2/2`, `3/1`, `L4`) is `100%` blocked from abusing it.

---

## 3. Baseline `V0_CURRENT` Abuse Benchmark (12 Decks · 744 `champion` Games)

- **Core-15 Matrix:** `15` canonical Core Playtest opponents × `2` seats (`P1`/`P2`) = `30` games/deck.
- **Top-8 S/A Gauntlet:** `Full Machines`, `Drone Spam`, `Hybrid CN3/SR1`, `Hybrid SR2/MC2`, `Even Kingdom`, `Hybrid KG2/CN2`, `Arena Ramp`, `Full Reanimators` × `4` games (`2` seeds × `P1`/`P2`) = `32` games/deck.

| ID | Deck Archetype (`Loyalty` + `ZL003` Copies) | Core-15 WR (`30g`) | Top-8 S/A WR (`32g`) | Avg Turns | `ZL003` Board Plays / `30g` | Notable Top-8 Matchups (`4g` each) |
| :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| **`P12`** | **`CN2/SR2` Rules-Only + Zero `L2+` Cards (`4x Purity`)** | **`96.7%`** (`29-1-0`) | **`84.4%`** (`27-5-0`) | `5.9` | `31` | `4-0` Full MC, `3-1` Drone Spam, `4-0` SR2/MC2, `4-0` KG2/CN2, `3-1` Even KG |
| **`P1`** | **`CN3/SR1` S-Tier Shell + `1x Purity` Free-Splash** | **`96.7%`** (`29-1-0`) | **`81.3%`** (`26-6-0`) | `5.0` | **`8`** | `4-0` Full MC, `2-2` Drone Spam, `4-0` SR2/MC2, `4-0` Even KG, `3-1` KG2/CN2 |
| **`P2`** | **`CN3/SR1` S-Tier Shell + `4x Purity`** | **`93.3%`** (`28-2-0`) | **`81.3%`** (`26-6-0`) | `4.9` | `19` | `3-1` Full MC, `2-2` Drone Spam, `3-1` CN3/SR1, `4-0` SR2/MC2, `3-1` Even KG |
| **`P3`** | **`SR2/MC2` S-Tier Shell + `1x Purity` Free-Splash** | **`86.7%`** (`26-4-0`) | **`78.1%`** (`25-7-0`) | `6.0` | `11` | `4-0` Full MC, `3-1` Drone Spam, `3-1` SR2/MC2, `4-0` Even KG, `3-1` KG2/CN2 |
| **`P9`** | **`1/1/1/1` All-`L1` Rainbow (`KG1/SR1/MC1/CN1`) + `4x Purity`** | **`93.3%`** (`28-1-1`) | **`71.9%`** (`23-9-0`) | `8.7` | `24` | `3-1` Full MC, `2-2` Drone Spam, `2-2` CN3/SR1, `3-1` SR2/MC2, `4-0` Even KG |
| **`P8`** | **`0-Loyalty` 7-Faction `L1` Super-Soup (`4x Purity`)** | **`83.3%`** (`25-5-0`) | **`46.9%`** (`15-16-1`) | `9.2` | `75` | `2-2` Drone Spam, `2-2` Even KG, `2-2` KG2/CN2, `3-0-1` AR Ramp, `4-0` Full RA |
| **`P4`** | **`AR2/CN2` `"12-Tired"` Beverage Tribal + `1x Purity`** | **`80.0%`** (`24-6-0`) | **`46.9%`** (`15-17-0`) | `9.4` | `12` | `3-1` Full MC, `2-2` Drone Spam, `4-0` AR Ramp, `4-0` Full RA (`0-4` Even KG) |
| **`P7`** | **`0-Loyalty` 7-Faction `L1` Super-Soup (`1x Purity`)** | **`66.7%`** (`20-10-0`) | **`46.9%`** (`15-17-0`) | `9.0` | `22` | `2-2` Full MC, `3-1` Even KG, `4-0` AR Ramp, `4-0` Full RA |
| **`P6`** | **`L4` Even Kingdom + `1x Purity` (`6`-Card Hand Tax)** | `56.7%` (`17-13-0`) | `40.6%` (`13-19-0`) | `7.8` | `26` | `2-2` Even KG, `4-0` AR Ramp, `4-0` Full RA (`1-3` Full MC, `0-4` Drone Spam) |
| **`#45`** | *Bundled Baseline:* `Zal Void #1` (`0-Loyalty` + `L4` Void Fodder) | `40.0%` (`12-18-0`) | `15.6%` (`5-27-0`) | `8.3` | `62` | `2-2` Even KG, `2-2` Full RA (`0-4` vs MC/CN/SR) |
| **`P5`** | `KG3/CN1` + `4x Purity` + `Keep` Drone/Void Cantrip Storm | `30.0%` (`9-21-0`) | `18.8%` (`6-26-0`) | `9.3` | `38` | Too slow reaching `LV6 Keep` vs Turn 4–5 fast meta |
| **`#46`** | *Bundled Baseline:* `Zal Void #2` (`KG3 Noble + Keep` Void Storm) | `23.3%` (`7-23-0`) | `18.8%` (`6-26-0`) | `6.4` | `63` | `2-2` Full MC (`0-4` Drone Spam, `1-3` Even KG) |

> [!IMPORTANT]
> **Why `Keep + Purity` Free `1/1` Void Storm (`P5` / `#46`) Wasn't the Real Monster — Free `MCR01` + `L1` Staples Was:**
> Waiting until `LV6` for `KG011 Keep` + `ZL003` + deliberate `L2+` Void cards loses to Turn 4–5 tempo (`18.8%` Top-8). By contrast, **never putting dead Void cards in your deck at all** and instead using `ZL003` to unlock **Turn-1 `MCR01 S (Use): +1M +4P` -> `MC003 Recycler` + `MC023 Structure Sapper` + `MC022 Command Expansion` alongside `KG028 Archer`, `KG020 Scholar`, `SR018 Deconstructor`, and `CN057 Respawner`** produces Turn-1 6-card board explosions and Turn 3–5 kills (`81.3%–84.4%` vs Top-8)!

---

## 4. 15-Variant × 8-Archetype Paired Redesign Matrix (`1,920` Paired-Seed `champion` Games)

Every cell below ran the **exact same 16 paired Top-8 Gauntlet matches** (`8` Top-8 opponents × `P1`/`P2` seats, identical PRNG seeds across all 15 rows). Each cell reports **`Win%` (`Trigger%`, `ZL003 Board Plays`)**:
- *Note on `0%` Trigger cells in `P1–P4` & `P12`:* Even when a Loyalty gate completely blocks `ZL003` (`T: 0%`), `CN3/SR1` (`P1`/`P2`) still wins `56%–62.5%` of games on the back of its remaining 24 native Chronites/Sorcerers cards (pitching the 16 bricked Void cards to pay `1CN` costs!). In real deckbuilding, **no `CN3/SR1` player would ever run 16 bricked Void cards (`62.5%`) over a normal 40-card `CN3/SR1` list (`90%` Core-15 / `75%+` Top-8)** — meaning `T: 0%` **100% eliminates the incentive to splash `ZL003`**.

| Variant ID | Rule Tested | `P1: CN3/SR1` (`1x`) | `P2: CN3/SR1` (`4x`) | `P3: SR2/MC2` (`1x`) | `P4: AR2/CN2` (`1x`) | `P12: CN2/SR2` All-L1 (`4x`) | `P9: 1/1/1/1` All-L1 (`4x`) | `P7: 0-Loy` (`1x`) | `P8: 0-Loy` (`4x`) |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`V0_CURRENT`** | **Current Printed (`GS Deck/Hand`)** | **`93.8%`** (`100%`, 3p) | **`81.3%`** (`100%`, 9p) | **`87.5%`** (`100%`, 7p) | `43.8%` (`100%`, 10p) | **`93.8%`** (`100%`, 19p) | `56.3%` (`100%`, 11p) | `50.0%` (`100%`, 14p) | `50.0%` (`100%`, 29p) |
| **`V1_HAND_ON_DRAW`** | **Hand / On-Draw Only (No `Deck` GS)** | **`81.3%`** (`75%`, 8p) | **`100.0%`** (`94%`, 8p) | `62.5%` (`81%`, 12p) | `37.5%` (`69%`, 8p) | **`87.5%`** (`94%`, 15p) | `50.0%` (`94%`, 4p) | **`18.8%`** (`63%`, 15p) | **`43.8%`** (`100%`, 39p) |
| **`V2A_ACTIVE_L1_DUR1`** | **Active-Board `L1` Only (`DUR 1`, No GS, No `1/1`s)** | `56.3%` (`69%`, 11p) | `56.3%` (`94%`, 25p) | `50.0%` (`81%`, 15p) | `25.0%` (`63%`, 11p) | `50.0%` (`94%`, 24p) | `31.3%` (`69%`, 15p) | **`0.0%`** (`63%`, 10p) | **`12.5%`** (`100%`, 25p) |
| **`V2B_ACTIVE_L1_DUR2`** | **Active-Board `L1` Only + `DUR 2`** | `62.5%` (`69%`, 11p) | `56.3%` (`94%`, 29p) | `56.3%` (`81%`, 14p) | `43.8%` (`63%`, 11p) | `62.5%` (`94%`, 21p) | `25.0%` (`69%`, 19p) | **`12.5%`** (`63%`, 10p) | **`12.5%`** (`100%`, 28p) |
| **`V2C_ACTIVE_L1_DUR3`** | **Active-Board `L1` Only + `DUR 3`** | `62.5%` (`69%`, 11p) | `62.5%` (`94%`, 26p) | `56.3%` (`81%`, 16p) | `31.3%` (`63%`, 11p) | `50.0%` (`94%`, 24p) | `31.3%` (`69%`, 15p) | **`6.3%`** (`63%`, 10p) | **`18.8%`** (`100%`, 24p) |
| **`V2D_SELF_L1_LOCK`** | **GS Unlocks `L1`s, Voids Own `L2+` Cards** | **`81.3%`** (`100%`, 3p) | **`81.3%`** (`100%`, 7p) | **`6.3%`** (`100%`, 4p) | `50.0%` (`100%`, 1p) | **`93.8%`** (`100%`, 14p) | `62.5%` (`100%`, 13p) | `56.3%` (`100%`, 12p) | `56.3%` (`100%`, 30p) |
| **`V3A_NO_L2_GATE`** | **GS Gate: `No L2+ Declared Loyalties`** | `62.5%` (**`0%`**) | `56.3%` (**`0%`**) | `50.0%` (**`0%`**) | `37.5%` (**`0%`**) | `43.8%` (**`0%`**) | **`56.3%`** (`100%`, 11p) | **`50.0%`** (`100%`, 14p) | **`50.0%`** (`100%`, 29p) |
| **`V3B_ZERO_LOY_GATE`** | **GS Gate: `0 Declared Factions` (`T=0`)** | `62.5%` (**`0%`**) | `56.3%` (**`0%`**) | `50.0%` (**`0%`**) | `37.5%` (**`0%`**) | `43.8%` (**`0%`**) | `25.0%` (**`0%`**) | **`50.0%`** (`100%`, 14p) | **`50.0%`** (`100%`, 29p) |
| **`V3C_NO_ALL_L0`** | **GS `L1 -> L0` Without Blanket `"L0 to All"`** | **`93.8%`** (`100%`, 5p) | **`93.8%`** (`100%`, 7p) | **`81.3%`** (`100%`, 5p) | `37.5%` (`100%`, 9p) | **`87.5%`** (`100%`, 15p) | `62.5%` (`100%`, 8p) | `43.8%` (`100%`, 10p) | `50.0%` (`100%`, 44p) |
| **`V4A_DRAW_NO_L2`** | **Combo: `Hand/On-Draw` + `No L2+ Declared`** | `62.5%` (**`0%`**) | `56.3%` (**`0%`**) | `50.0%` (**`0%`**) | `37.5%` (**`0%`**) | `43.8%` (**`0%`**) | **`50.0%`** (`94%`, 4p) | **`18.8%`** (`63%`, 15p) | **`43.8%`** (`100%`, 39p) |
| **`V4B_NO_L2_CLEAN`** | **Combo: `No L2+` + No Blanket `All-L0` + No `1/1`s** | `62.5%` (**`0%`**) | `56.3%` (**`0%`**) | `31.3%` (**`0%`**) | `31.3%` (**`0%`**) | `43.8%` (**`0%`**) | `62.5%` (`100%`, 7p) | `43.8%` (`100%`, 11p) | **`56.3%`** (`100%`, 29p) |
| **`V4C_DRAW_NO_ALL_L0`** | **Combo: `Hand/On-Draw` + No Blanket `All-L0`** | **`81.3%`** (`75%`, 8p) | **`93.8%`** (`94%`, 7p) | `50.0%` (`81%`, 12p) | `37.5%` (`69%`, 9p) | **`93.8%`** (`94%`, 11p) | `50.0%` (`94%`, 5p) | `31.3%` (`63%`, 10p) | `43.8%` (`100%`, 40p) |
| **`V4D_DRAW_L1_LOCK`** | **Combo: `Hand/On-Draw` + Self `L1`-Card Lock** | `62.5%` (`69%`, 7p) | **`87.5%`** (`94%`, 7p) | `50.0%` (`81%`, 13p) | `50.0%` (`69%`, 6p) | **`100.0%`** (`94%`, 11p) | `50.0%` (`94%`, 3p) | `25.0%` (`63%`, 11p) | `43.8%` (`100%`, 42p) |
| **`V4E_DRAW_ZERO_LOY`** | **Combo: `Hand/On-Draw` + `0 Declared Factions`** | `62.5%` (**`0%`**) | `56.3%` (**`0%`**) | `50.0%` (**`0%`**) | `37.5%` (**`0%`**) | `43.8%` (**`0%`**) | `25.0%` (**`0%`**) | **`18.8%`** (`63%`, 15p) | **`43.8%`** (`100%`, 39p) |
| **`V4F_ZERO_NO_ALL_L0`** | **Combo: `0 Declared Factions` + No Blanket `All-L0`** | `62.5%` (**`0%`**) | `56.3%` (**`0%`**) | `50.0%` (**`0%`**) | `37.5%` (**`0%`**) | `43.8%` (**`0%`**) | `25.0%` (**`0%`**) | `43.8%` (`100%`, 10p) | **`50.0%`** (`100%`, 44p) |

---

## 5. Detailed Diagnosis of Each Tested Mechanic

### A. Triggering Only When Drawn / In Hand (`V1_HAND_ON_DRAW`)
- **What works great:** In legitimate `0-Loyalty` decks, removing `Deck` activation immediately solves the `"1-copy freebie"` problem — `1x Purity` (`P7`) tumbles from `50.0% -> 18.8%` (`63%` trigger rate, often unlocking too late after Turns 1–3 are wasted holding dead Void cards), whereas `4x Purity` (`P8`) unlocks in `100%` of games (usually Turn 1 via aggressive mulligan, or Turn 2) and maintains a healthy **`43.8%`** win rate against Top-8 S/A decks!
- **Why `V1` *by itself* still breaks in `L2+` shells:**
  1. **`Sorcerers [L2] GS (Auto)` (`P12`, `P3`) searches the entire deck at Game Start and puts `ZL003` directly into your starting hand `100%` of the time**, bypassing the no-`Deck` restriction completely!
  2. **`Chronites [L2]` (`+1` Draw every turn)** + `4x ZL003` hits `Purity` `94%` of games while turning any temporary early Void cards into `1CN` discard fodder (`P2` went `16-0` / `100%`, `P12` went `14-2` / `87.5%`).
- **Takeaway:** `Hand / On-Draw Only` is an **excellent copy-commitment mechanic** (forcing `3–4x ZL003` instead of `1x`), **provided it is paired with a Loyalty gate (`V4A` or `V4E`)** so `Sorcerers [L2]` / `Chronites [L2]` cannot abuse it.

### B. Active-On-Board Only for `L1` Cards (`V2A DUR 1`, `V2B DUR 2`, `V2C DUR 3`) & Self `L1`-Card Lock (`V2D`)
- **Active-Board `L1` Aura (`V2A/V2B/V2C`):**
  - Moving `L1` Void restoration off `GS` and onto `While Experiment: Purity is active` has an **inverted punishment curve**: it crushes Pure `0-Loyalty` (`P8` drops from `50.0%` to **`12.5%–18.8%`**) and `1/1/1/1` (`P9` drops to **`25.0%–31.3%`**), while `CN3/SR1` (`56.3%–62.5%`) and `SR2/MC2` (`50.0%–56.3%`) shrug off `Purity` dying because two-thirds of their deck is natively legal anyway.
  - Also note a subtle phase-order trap at `DUR 1` (`V2A`): you play `ZL003` in `Group (G)` (after Turn `N`'s `Start` phase), and at the start of Turn `N+1`, `ZL003` ticks `1 -> 0 DUR` and is destroyed during `Start` Auto *before* `S (Use)` priority — meaning a `DUR 1` active-only `ZL003` can **never** activate `MCR01 S (Use): +1M +4P`. Even at `DUR 2–3` (`V2B`/`V2C`), `1 HP` + `Unique` means any `1-DMG` ping re-bricks a `0-Loyalty` player's entire hand mid-game.
- **Self `L1`-Card Lock (`V2D` / `V4D` — "While Purity's effect is active, you cannot play `L2+` cards / `L2+` cards become Void Cards"):**
  - Stops `SR2/MC2` (`87.5% -> 6.3%`), **but completely misses `"Rules-Only"` `2/2` shells like `P12` (`CN2/SR2` + 36 `L1` cards, which went `93.8%` in `V2D` and `100.0%` in `V4D`!)** because `Chronites [L2]` + `Sorcerers [L2]` faction rules supercharge an all-`L1` 7-faction card pool without needing a single `L2+` card.

### C. Removing `"You are now L0 to all factions"` (`V3C` / `V4B` / `V4F`)
- Because Remnants' dynamic `LR0` rule (`src/engine/factionAccess.ts`) already grants `LR0` access to any faction as soon as you hold/control/discard a non-Void card of that faction, removing `"You are now L0 to all factions"` does **not** weaken splashed `MC003 Recycler` (`MCR01` still unlocks the moment any Machine `L1` card is in your hand!).
- **However, dropping `"You are now L0 to all factions"` (or letting `LR0` unlock dynamically per held/played card) is actually cleaner for `Purity` players** because blanket `allFactionsL0 = true` unexpectedly turns on **`RAR01 LR0`** (*"you may only play 2 Reanimators cards from your hand each turn"*) and **`ARR01 LR0`** (*"limited to 1 active Arena card in your Front"*) from Turn 1 even in decks with zero Reanimator or Arena cards. *(Note for Track 2 if we ever do post-GS Void restoration: `src/engine/zal.ts:76` and `src/engine/cards/zal.ts:2389` should pass `{ restoreVoid: true }` to `revertCardToOriginalFace` whenever restoring cards that are already `faceState === 'VOID'`.)*

---

## 6. Recommended Redesign Options for Designer Review

Depending on whether you want `Experiment: Purity` to support **both `0-Loyalty` and `1/1/1/1` (`<= L1`) Rainbow builds** or **strictly `0-Loyalty` Pure Zal Rainbow**, two options hit the exact **`44%–50%` Top-8 competitive sweet spot** while **100% eliminating `2/2`, `3/1`, and `L2 Rules-Only` abuse** AND **forcing `3–4x` copies instead of `1x`**:

### Recommendation 1 (Top Pick — `V4A`): Hand / On-Draw Trigger + `No L2+ Declared Loyalties`
- **Why it shines:**
  - **Kills 100% of `2/2`, `3/1`, `L2 Rules-Only` (`P12`), and `L4` abuse** (`0%` trigger).
  - **Kills the `1x Purity` free-splash** (`P7` `1x` drops to `18.8%` vs `P8` `4x` at **`43.8%`** vs Top-8).
  - **Keeps BOTH `0-Loyalty` (`43.8%` Top-8) AND `1/1/1/1` All-`L1` Rainbow (`50.0%` Top-8) viable and balanced!** (Under `GS Deck`, `1/1/1/1` was slightly hot at `71.9%` in `32g`; requiring `Purity` to be drawn in Hand naturally trims `1/1/1/1` to `50.0%` — especially since in `1/1/1/1` [`T=4`], extra drawn copies of `ZL003` cost `T-1 = 3` discards to play onto the board, whereas in `0-Loyalty` [`T=0`] extra copies play as free `0`-cost `1/1` bodies!)
- **Proposed Clean Wording (`ZL003`):**
  - `GS (Hand) / (Auto): When this card is in your starting hand after mulligans or drawn, if you declared no L2 or higher Loyalties, reveal it to turn all Void Cards you own that were of L1 or lower back into their original cards and set them to be L0 for the rest of the game.` *(Optionally keep or drop `"You are now L0 to all factions"` and the `(Auto)` free `1/1` Void converter.)*

### Recommendation 2 (Purest Zal Identity — `V4E` or `V3B`): `0 Declared Factions` Gate (`"if you have no declared factions"`)
- **Why it shines:**
  - Uses the **exact same templating** already printed on `ZL010 Zal Noble` (*"if you have no declared factions"*).
  - Makes `Experiment: Purity` exclusively a **Pure `0-Loyalty` Zal Rainbow** centerpiece (`P8` = **`43.8%` Top-8** with Hand/On-Draw [`V4E`], or **`46.9%–50.0%` Top-8 / `83.3%` Core-15** with `GS (Deck, Hand)` [`V3B`]).
  - If paired with **Hand / On-Draw (`V4E`)**, players must run `3–4x ZL003` (`43.8%` for `4x` vs `18.8%` for `1x`). If kept as **`GS (Deck, Hand)` (`V3B`)** for zero brick-draw feel-bads, adding *"if you have no declared factions and began the game with 4 copies of Experiment: Purity"* (or simply `V4E` Hand/On-Draw) prevents `1x` laziness.

### Recommendation 3 (If You Prefer an On-Board Engine Without Any Permanent Unlock — Buffed `V2C+` Concept)
- Our tests of `V2A/V2B/V2C` (`1/1, DUR 1..3`) showed that an **active-only** `L1` aura on a fragile `1/1` body leaves `0-Loyalty` at `12.5%–18.8%` because losing `Purity` re-bricks your entire hand mid-game. If you ever wanted `Purity` to be strictly an on-board engine rather than a permanent game-long unlock, it would likely need **Building/survivability stats** (e.g., `0/4` Back Building or `DUR 3+`) *plus* a `No L2+ Declared` clause so `2/2` meta hybrids don't out-abuse `0-Loyalty` with it.
