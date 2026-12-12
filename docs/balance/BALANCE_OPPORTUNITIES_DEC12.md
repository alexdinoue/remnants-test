# Remnants Balance Opportunities & Structured Patch Proposals (Dec 12)

> **Source Dataset:** **6,960+ `champion` (`Gen-030` + Dec 12 tactical polish) games** across **56 distinct 40-card decks** (15 Core Playtest CSV decks + 41 theorycrafted custom decks across 6 categories, **222 / 270 playable cards** drawn and tracked in live matches; `0 STUCK / 0 ENGINE_ERROR / 0 INVARIANT_VIOLATION`).
> **Status:** **Proposal & Telemetry Only** — zero live card stats or rules in `src/data/raw/seedTabs.json` have been mutated.
> **Designer Review Addendum (Dec 12 Evening):** Following designer review of these initial numbers, see:
> - `docs/balance/BOT_COACHING_BRIEF_DEC12.md` — Confirms 5 bot-heuristic gaps (`GH` `Gene`-tucking & `GENE_L3_MOVE_ANY`, `Arena` opponent-turn Crowd floating & `>4` Sideline cap explaining `AR019` Dino stranding, `Even Kingdom` `LV7–9` `Firestorm` push, `Reanimators` Bury priority, and anti-meta tech targeting).
> - `docs/balance/THEORYCRAFT_BALANCE_SKETCHES_DEC12.md` — Updated surgical theorycraft sketches honoring canonical design pillars (**4–5 turn** proactive baseline clock, **`GHR01` intentionally having no `[L2]`/`[L4]` Faction Rules**, **`AR019` Desperation Dinosaur kept at `12B`**, surgical Machines Drone+Ping trims, `KG001` Firestorm options, and `SR015` Lockdown spell-mage rework concepts).
> - `docs/balance/ANTI_META_TECH_EXPERIMENT_DEC12.md` — Controlled 396-game headless experiment testing 6–8 card anti-meta tech swaps vs. dedicated Anti-S counter-decks.

---

## 1. Executive Meta Snapshot: Faction Power Ladder & Turn Clock

### A. Canonical Meta Gauntlet Boss Dominance (2,460 Games vs. All 41 Custom Decks)

| Rank | Canonical Gauntlet Opponent | Faction / Loyalty | Boss Win Rate (246g) | W–L–D | Balance Signal |
|---:|---|---|---:|---:|---|
| 1 | `playtest-full-machines` | `Machines L4` | **92.7%** | 228–18–0 | **S+ Outlier** (even beat 85% WR `KG L4 Noble Cavalry` 6–0) |
| 2 | `playtest-agro-arena-kingdom` | `Arena L3 / Kingdom L1` | **78.3%** | 191–52–3 | Strong fast-tempo benchmark |
| 3 | `playtest-andreas-even-kingdom` | `Kingdom L4` | **74.4%** | 183–63–0 | Strong proactive ramp benchmark |
| 4 | `playtest-full-chronites` | `Chronites L4` | **67.1%** | 164–80–2 | Healthy upper-tier tempo/value |
| 5 | `playtest-minion-sorcs` | `Sorcerers L4` | **50.6%** | 124–121–1 | **Ideal 50% Midline Anchor** |
| 6 | `playtest-arena-ramp` | `Arena L4` | **39.2%** | 92–145–9 | Struggles with stranded `6C–12B` payoffs |
| 7 | `playtest-full-zal` | `0-Loyalty Pure Zal` | **32.5%** | 51–137–58 | High stall/draw rate (`23.6%` turn-cap draws); lacks closing clock |
| 8 | `playtest-full-reanimators` | `Reanimators L4` | **21.1%** | 46–188–12 | Overrun before Turn-5+ graveyard engine comes online |
| 9 | `playtest-full-gene-hunters` | `Gene Hunters L4` | **13.4%** | 31–211–4 | **Structural Card-Economy Deficit** at Pure L4 |
| 10 | `playtest-hand-destruction-sorcs` | `Sorcerers L4 + Zal` | **2.4%** | 4–238–4 | Gimmick attrition shell; lacks board survival vs. Turn 5–8 clocks |

### B. Pure L4 vs. Hybrid L2+ Performance by Faction

| Faction | Pure L4 Avg Gauntlet WR | Pure L4 Avg Peer Elo | Pure L4 Avg Turns | Best `L2/L2` Hybrid WR & Elo | Diagnosis (Balance vs. AI Pilot) |
|---|---:|---:|---:|---|---|
| **Machines** | **84.2%** | **2102** | **4.9 T** | **76.7%** (`KG2/MC2`, 2053 Elo) | **True Balance Outlier:** Turn 4.6–5.1 kill clock compresses the entire meta (`MC3/KG1` Zero-Attack Fortress also hit **88.3% WR** in **5.0 turns**). |
| **Kingdom** | **70.8%** | **1778** | **10.3 T** | **85.0%** (`KG2/CN2`, **2298 Elo**, 16–0) | Strong, fair 8–12 turn clock; `KG016` Noble & `KG2/CN2` tempo-burn sit at top of non-Machines meta. |
| **Chronites** | **69.6%** | **1782** | **8.4 T** | **80.0%** (`KG2/CN2`, 2103 Elo) | Healthy high-skill curve; `CN023/CN024` Planar Hopper/Wraith & `[L2]` extra draw power strong hybrids. |
| **Arena** | **54.6%** | **1546** | **12.7 T** | **75.0%** (`MC2/AR2`, 1804 Elo) | Healthy faction core, but **`6C–12B` top-end cards strand 77%–94% of games** due to End-phase C/B wipe. |
| **Sorcerers** | **51.7%** | **1595** | **10.7 T** | **58.3%** (`SR2/RA2`, 1681 Elo) | **Gold-standard 50–58% balance** in proactive builds (`Construct & Whirling Artillery` `57.5%`); a few utility spells lag. |
| **Reanimators** | **33.8%** | **1287** | **14.8 T** | **58.3%** (`SR2/RA2`, 1681 Elo) | **Mixed (50% Meta Clock / 50% Card Drag):** Crushed 0–16 by Turn-5 Machines; `Summoning Stone` v2 jumped `+12.5%` (`41.7%` WR), while `RA005`/`RA009`/`RA028` drag WR down. |
| **Gene Hunters** | **22.9%** | **813** | **8.8 T** | **58.3%** (`CN2/GH2`, 1790 Elo) & **50.0%** (`SR2/GH2`, 1732 Elo) | **True Structural Faction-Rule Deficit:** `GH` cards thrive when paired with a draw engine (`CN2` or `SR2`), proving the AI pilots Absorb/Consume competently—Pure `GH L4` starves on cards and lacks any `[L2]` or `[L4]` faction rules! |

---

## 2. Deep-Dive Balancing Opportunities

### Opportunity #1 — Decompressing Machines' Turn 4.6–5.1 Kill Clock (Priority: High)

**Why Machines is warping the meta:**
Across all three Machines shells—`Full Machines` (`92.7%` Boss WR), `MC L4: Zapper, Striker & Firewall Grid` (`85.0%` WR, `5.1T`, `2198` Elo), `MC L4: Nuclear Plant, Infiltrator & Virus` (`83.3%` WR, `4.6T`, `2006` Elo), and `Wacky #4: Zero-Attack Firewall, Infiltrator & Cannon Fortress` (`MC3/KG1`, `88.3%` WR, `5.0T`, `2102` Elo)—Machines ends games on **Turn 4.6–5.1**, before midrange or scaler factions reach Turn 6.

Four compounding mechanics create a **Turn-1 triple-engine explosion**:
1. **Turn-1 Resource Burst (`MCR01` + `MC002 Jumpstart`):** `[L1] GS` grants `2M`, and Turn-1 `S (Use)` adds `+1M +4P` (`3M 4P` total on Turn 1 with zero drawback—unlike Kingdom `[L2] S (Use)` skipping Draw + Combat). Because nearly every staple engine costs `1M 2P`, Machines deploys **two `1M 2P` permanent engines on Turn 1** (or three with `0`-cost `MC002 Jumpstart`, whose `2` self-damage is irrelevant in a 5-turn game).
2. **`Initialize` Double-Dipping on Damage & Draw (`MC004`, `MC001`, `MC013`, `MC021`):** `MC004 Drone Cannon` (`1M 2P`, `0/4`, `Initialize` 2 DMG), `MC001 Collector` (`1M 3P`, `Store 3`, `Initialize` `+3P` & `Draw 1`), and `MC021 Pylon` (`1M 2P`, `Store 5`, `Initialize` `+X P`) pay back their resources or deal burn **immediately on play** and again at the start of Turn 2.
3. **Unbreakable Early Blocker (`MC013 Defender` — `#1` DrawWR card in the dataset at `88.2%` WR, `+4.8%` DrawΔ):** At `1M 2P`, `0/4`, `Store 4`, auto-full-heal every Start phase (`Set HP to 4`), and repeatable `Discharge 2` combat interception, `Defender` completely blanks early aggro/midrange attacks while storing `4P` and synergizing with `MC006 Firewall` (`0-ATK` 2-DMG pre-battle thorns).
4. **Triple `[L3]` Spike on `MCR01`:** Hitting `[L3]` simultaneously grants **(a)** unexhausted Drones by default, **(b)** `D (Auto): Play top of deck as a Drone`, AND **(c)** `D (Auto): Draw 1 more card`—an automatic `+1 card + 1 unexhausted 1/1 body` every single turn for `0` cost.

**Recommended Modular Tuning Menu (pick 2–3 gentle knobs rather than gutting the faction):**
- **`MCR01` (`[L1] GS` or `[L3] D (Auto)`):** Reduce `[L1] GS (Auto): Gain 2 Material` → **`Gain 1 Material`** (prevents routine Turn-1 double-`1M` engine openings unless `Jumpstart` is drawn), **OR** move `D (Auto): Draw 1 more card` from `[L3]` → **`[L4]`** (separating `[L3]` free unexhausted top-deck Drone from `[L4]` extra card draw, which also curbs `MC3/KG1` `88.3%` fortress builds).
- **`MC002` Jumpstart (`Cost 0`, `DUR 0`):** Change `(Play)` from `Create 2 Power and 1 Material, then play as a Drone 1 card from your discard` → **`Create 2 Power and 1 Material`** (removing the free extra unexhausted Drone body from a 0-cost ritual, or costing `1P`).
- **`MC013` Defender (`1M 2P`, `0/4`, `Store 4`):** Increase cost to **`1M 3P`** (or reduce `Store 4` → **`Store 3`** and `S (Auto): Heal 1 HP` instead of full `Set HP to 4` reset).
- **`MC004` Drone Cannon (`1M 2P`, `0/4`) & `MC010` Infiltrator (`1M 2P`, `—/3`):** Lower `MC004` HP `4` → **`3`** (so opposing removal/combat can answer it) or remove `Initialize` from `MC004` so opponent gets 1 turn of counterplay before eating 2 burn; consider `MC010` Infiltrator `1M 2P` → **`1M 3P`** (since it ignores Back slot limits, reveals hand on `Initialize`, and guarantees `2` burn on exit).

---

### Opportunity #2 — Pure `Gene Hunters L4` Card Economy & Missing `[L2]`/`[L4]` Rules (Priority: High)

**What the 6,960-game A/B data proved:**
- **It is NOT an AI piloting failure:** When Gene Hunters is paired at `L2/L2` with a faction that draws cards—`Hybrid CN2/GH2` (**`58.3%` WR, `1790` Elo**) and `Hybrid SR2/GH2` (**`50.0%` WR, `1732` Elo, `12–4` Peer record**)—the AI pilots `Carnivorous Fungus`, `Consumption Cube`, `Raptortoise`, `Failed Merge`, and Husk/Consume lines at an upper-tier competitive level!
- **Why Pure `Gene Hunters L4` collapses (`22.5%–23.3%` Custom WR, `13.4%` Gauntlet Boss WR):**
  1. **Zero `[L2]` and Zero `[L4]` Faction Rules on `GHR01`:** Looking at `GHR01`, every rule unlocks at `L0`, `[L1]`, or `[L3]`. Declaring `Gene Hunters L4` grants **no `[L4]` faction rule whatsoever** (and `[L2]` grants no faction rule either!).
  2. **Severe Card-Advantage Deficit:** Every other faction gains `+1` to `+2` cards/tokens per turn from its `L2–L4` Faction Rules (`KG L4` `+1` draw, `MC L3` `+1` draw `+1` Drone, `AR L3` `+1` draw, `CN L2` `+1` draw, `SR L1` discard-MP recovery, `RA` `Living` draw). Gene Hunters gets **`0` bonus draws and `0` free Husks**, while its core `G/R (Use): Create 1 Husk from any card in your hand` + `Cost: A2` / `A3` cards consume **2–4 cards from hand/field to deploy a single unit**.
  3. **Fragile 1-HP L3 Payoffs:** `GH012 Replicating Slimalgae` (`LR3`, `Cost A2`, `1 HP`, `DUR 3` — Pure GH's primary draw engine!) dies to any `1-DMG` ping (`Archer`, `Toxiguana`, `Mage`, `Deconstructor`) immediately after eating an `A2` stack, and `GH024 Assimilating Amoeba` (`LR3`, `Cost A3`, `0/1`!) requires a 3-card Absorb stack onto a `0/1` body that must *survive* a battle to trigger.

**Recommended Buffs for Pure `Gene Hunters` (`L2–L4`):**
- **`GHR01` New `[L2]` & `[L4]` Faction Rules (Requires small Track 2 engine hook):**
  - **`[L2] S (Auto)` or `D (Auto)`:** *"The first time you Absorb a card or play a Husk each turn, if you have fewer cards on your field than your opponent, play the top card of your deck as a Husk"* — **OR** simpler **`[L2] GS (Use): Play 1 card from the top of your deck as a Husk`** (giving GH an initial `A1` host without burning 2 opening hand cards!).
  - **`[L4] D (Auto): Draw 1 more card`** (or **`[L4] Draw 1 the first time you Consume 1 or more cards on your turn`**) — directly rewards Pure `GH L4` commitment without buffing `L0–L2` splashes (which `AI_GUIDELINES.md` notes are already strong!).
- **Targeted Pure-GH Card Stat Buffs (Zero engine changes needed!):**
  - **`GH012` Replicating Slimalgae (`LR3`, `Cost A2`):** `HP 1` → **`HP 3`** (a 3-card `A2` L3 draw engine should not die to a single `1-DMG` Archer ping).
  - **`GH024` Assimilating Amoeba (`LR3`, `Cost A3`):** `Cost A3, 0/1` → **`Cost A2, 1/4`** (it *must* battle and survive to Absorb an opposing card; at `0/1` for `A3` it cannot survive combat without external buffs).
  - **`GH019` Queen Beever (`LR3`, `Cost A2`, `1/3`):** `Cost A2` → **`Cost A1`** (or `1/4`) so Pure GH can establish its deck-to-Husk producer on Turn 2 instead of needing `A2` first.

---

### Opportunity #3 — Un-Stranding Arena's `6C–12B` Top-End Cards (Priority: Medium)

**Telemetry Evidence (4 of the Top 5 most stranded cards in the entire 270-card game are Arena payoffs!):**
- `AR005 Fan Favorite` (`Cost 8C`, `5/6`): **`94.3%` Stranded Rate** (played in only `55 / 407` games drawn — yet **`65.5%` PlayWR** when actually cast!).
- `AR013 Solo Champion` (`Cost 5C`, `3/5`, sidelines your entire Front): **`93.0%` Stranded Rate** (`6 / 57` games; `33.3%` PlayWR).
- `AR016 Crowd-Fueled Fighter` (`Cost 8C or 8B`, `3/3`): **`87.0%` Stranded Rate** (`2 / 54` games).
- `AR019 Desperation Dinosaur` (`Cost 12B`, `8/10`, destroys your entire field including Crowd Members!): **`87.0%` Stranded Rate** (`12 / 446` games).
- `AR015 Comeback Champ` (`Cost 6C`, `6/3`): **`77.2%` Stranded Rate** (`126 / 443` games).

**Root Cause:** Unlike Machines Material or Kingdom LV, **Cheers and Boos wipe to `0` at every End phase (`ARR01 E (Auto)`)**. Paying `8C` or `12B` in a single Group/Regroup phase requires banking `4–6+` unexhausted Crowd Members across opponent turns *plus* same-turn deaths—which almost never happens against fast opponents (and on `AR019`, paying `12B` then destroys all the Crowd Members you built!).

**Recommended Cost/Stat Adjustments (Zero engine changes needed!):**
- **`AR005` Fan Favorite:** `Cost 8C` → **`Cost 6C`** (keep replay save at `6C` or `7C`).
- **`AR016` Crowd-Fueled Fighter:** `Cost 8C or 8B` (`3/3`) → **`Cost 5C or 5B`** (`3/3` — since it only starts scaling *after* entering play by eating *subsequent* newly made Cheers/Boos!).
- **`AR019` Desperation Dinosaur:** `Cost 12B` → **`Cost 8B`** (still a true comeback finisher requiring 8 Boos and wiping your own field, but reachable in real games before dying!).
- **`AR013` Solo Champion:** `Cost 5C, 3/5` → **`Cost 4C, 5/6`** (if it forces you to Sideline your entire Front and fight solo, `3/5` is smaller than standard `1-slot` fighters; `5/6` for `4C` matches the "Solo Champion" fantasy!).

---

### Opportunity #4 — Reanimators Early Tempo Floor & Underperforming Utility Cards (Priority: Medium)

**Separating Meta-Clock Distortion from Card Quality in Reanimators (`33.8%` Custom L4 WR):**
- Half of Reanimators' low Gauntlet WR comes from going `0–6` / `0–8` against Turn-5 Machines and fast `KG/AR` rush before reaching `8+` cards in Discard (`Summoning Stone` v2 jumped from `29.2%` → **`41.7%` WR** simply by speeding up Turn 1–2 board presence!).
- However, three specific Reanimators buildings consistently dragged down every build they appeared in (`-8%` to `-10%` `DrawΔ`):
  1. **`RA005` Immortal Mausoleum (`LR3`, `Cost B2`, `4 HP`, `18.3%–19.2%` DrawWR):** Costs **3 cards** (`self + Bury 2` from hand/field) just to mill 3 and gain `1 HP` when *Mausoleum itself* buries a Living card. Lowering cost **`B2` → `B1`** (or gaining `2 HP` + `(Play): Bury 3 from the top of your deck` counting toward its own Living heal—which already works, so `B1` makes it a viable Turn-1 stabilizer!).
  2. **`RA009` Soul Arena (`LR3`, `Cost B2`, `4 HP`, `-10.2%` DrawΔ):** Its passive `(Auto): The first time a minion is destroyed each turn, Return it to the top of its owner’s deck` is **symmetrical**—when you kill an opponent's strong attacker on your turn, Soul Arena puts that threat right back on top of your opponent's deck while denying your own graveyard depth! Making it **`your minion` / optional**, or lowering cost `B2` → **`B1`**, fixes the anti-synergy.
  3. **`RA028` Desecrated Grounds (`LR2`, `Cost B2`, `4 HP`, `-9.4%` DrawΔ):** Paying `B2` (3 cards) for a non-attacking building puts you so far behind on board that `-1 ATK` in battles doesn't stabilize. Lowering cost **`B2` → `B1`** (and `HP 4` → **`5`**) makes defensive control Reanimators viable.

**Sorcerers & Chronites Individual Watchlist Cards:**
- **`SR015` Lockdown (Designer-Flagged Rework):** Ready for mechanical redesign away from exact slot `#` memory; e.g., `Cost 1MP, SPD 2, Back Spell — G/R (Exh): Drain 2 to target an opposing minion or building. Until your next Start phase, it can’t attack, activate abilities, or leave the field via its controller’s effects. Repliable` (clean target-based lock instead of slot-index bookkeeping; requires Track 2 hook update).
- **`SR021` Repeater (`Cost 3MP`, `2 HP`, `-6.0%` DrawΔ):** `3MP` upfront + `Drain 2`/`Drain 3` (5–6 total MP before first activation on a fragile `2 HP` building) is very steep; **`Cost 2MP, 3 HP`** brings it in line.
- **`CN022` Time Thief (`Future`, `Cost 3CN`, `1/3`, `DUR 7`, `-11.6%` DrawΔ):** Paying `3CN` (4 cards from hand!) for a `1/3` that also *drains `3 DUR` from your own first Heralded card* (often unexpectedly flipping/destroying your own Heralded play!) hurt `CN2/GH2` and `CN L4` whenever drawn; **`Cost 2CN, 2/3`** (or making the `-3 DUR / +3 DUR` transfer `"you may"`) removes the self-sabotage.

---

### Opportunity #5 — `ZLR01` Empirical Verdict & Pure-Zal `T+2` Cost Curve (Priority: Designer Confirmation)

#### A. 5-Pair `ZLR01` (`L4 + Zal = 6-Card Start`) Controlled A/B Matrix (`1,200` Gauntlet Games + `250` Direct H2H Duels)

| A/B Pair | Loyalty Tier & Tax | No-Zal Gauntlet (120g) | `+Zal` Gauntlet (120g) | Gauntlet Δ | Direct 50-Game H2H (`+Zal` vs. `No-Zal`) | Why It Happened |
|---|---|---:|---:|---:|---|---|
| **Pair 1: Even Kingdom** | `L4` (`7c` vs `6c`, `T=1`) | **73.3%** (`6.7T`) | **55.8%** (`8.2T`) | `-17.5%` | **No-Zal wins `46–4`** (`8%` +Zal WR) | Even Kingdom skips Draw phase (`S (Use)`) Turns 1–3; `-1` starting card starves early double-leveling. |
| **Pair 2: Arena Ramp** | `L4` (`7c` vs `6c`, `T=1`) | **40.8%** (`10.8T`) | **39.2%** (`10.1T`) | `-1.6%` | **`+Zal` wins `39–7–4`** (`82%` +Zal WR!) | `[L3]` extra draw quickly refills hand; cheap `T=1` Zal value (`Materialize`, `Zal Home`) dominates the mirror! |
| **Pair 5: Reanimators Grave** | `L4` (`7c` vs `6c`, `T=1`) | **34.6%** (`10.2T`) | **32.5%** (`10.3T`) | `-2.1%` | **`+Zal` wins `22–20–8`** (`52%` +Zal WR!) | `T=1` discards pitch Reanimate targets + `[L2]` grants `Living` to `0`-cost `Zal Guard` / `Zal Eraser`! |
| **Pair 3: Kingdom/Chronites** | `L2/L2` (`7c` vs `7c`, `T=2`) | **83.3%** (`6.2T`) | **75.8%** (`6.1T`) | `-7.5%` | **`+Zal` wins `26–24`** (`52%` +Zal WR!) | `7`-card start preserved; `T=2` Tax trades evenly against `0`-cost `2/1` `Zal Sympathizer` tempo. |
| **Pair 4: Agro Arena/Kingdom** | `L3/L1` (`7c` vs `7c`, `T=2`) | **73.3%** (`8.4T`) | **68.3%** (`7.1T`) | `-5.0%` | **No-Zal wins `42–8`** (`16%` +Zal WR; `+Zal` +42 Peer Elo) | `T=2` discard costs empty hand in fast aggro mirrors, though `+Zal` hit faster `7.1T` kills & higher Peer Elo (`1942` vs `1900`). |

> **Recommendation on `ZLR01`:** **Keep `ZLR01` (`GS (Auto): If you declared an L4 faction, draw 1 less card to start with`) canonical as written.**
> Because mono-faction `L4` decks enjoy `T = 1` (making `T-1` cards **`0` cost** and `T` cards only `1` discard, half the Tax of `L2/L2` hybrids!), removing `ZLR01` would make splashing `0`-cost `Zal Watchtower`, `Zal Guard`, and `1`-discard `Materialize` nearly free in every `L4` deck. With `ZLR01` active, `+Zal` at `L4` is a genuine strategic trade-off: punishing draw-skipping curve decks (`Even Kingdom`) while remaining competitive or favored in draw-rich/graveyard `L4` shells (`Arena Ramp` `82%` H2H, `Reanimators` `52%` H2H).

#### B. Pure 0-Loyalty Zal (`T=0`) Control/Lock Pieces
Pure 0-Loyalty Zal (`playtest-full-zal` `32.5%` Boss WR with `58 / 246` turn-cap draws; `Pure 0-Loyalty Monolith & Watchtower` **`48.3%` WR**) is close to 50% in proactive builds, but its `T+2` prison buildings/spells underperformed sharply (`-11%` to `-12.5%` `DrawΔ`):
- **`ZL017` Zal Monolith (`Cost T+2`, `DUR 5`, `-12.1%` DrawΔ):** Even in Pure Zal (`T=0`), discarding `2` cards for a `0-HP` aura that doesn't impact `L0–L2` attackers (`Drones`, `Archers`, `Chronite L1/L2`) is too costly; **`Cost T+1`** makes it a real anti-L3/L4 tech piece.
- **`ZL019` Zal Arena (`Cost T+2`, `8 HP`, `-12.5%` DrawΔ, `9.7%` PlayWR):** Locking *your own* minions out of natural attacks while bouncing battle-killed enemy minions back to their owner's hand (re-triggering enemy `(Play)` effects!) stalled games to Turn 24–36; **`Cost T+1`** (or only bouncing *your* destroyed minions / non-token minions) prevents self-lock.
- **`ZL029` Subjugate (`Cost T+2`, `DUR 0`, `0%` PlayWR):** Paying `3–4` cards (`self + T+2` discards) for a 1-turn tax aura (`DUR 0`) is almost never card-positive; **`Cost T+1` (or `DUR 1`)** gives it a playable window.

---

## 3. Master Patch Proposal Table (For Designer Review)

| Priority | ID | Card / Rule Name | Current | Proposed | Target Outcome | Needs Track 2 Engine Change? |
|---|---|---|---:|---:|---|:-:|
| **P1** | `MCR01` | Machines Rules | `[L1] GS: Gain 2M` & `[L3] D: Top-deck Drone + Draw 1` | `[L1] GS: Gain 1M` **and/or** move `D (Auto): Draw 1 more` to `[L4]` | Slow Turn-1 double-engine opening & Turn-5 kill clock (`92.7%` → `~55–65%`) | **Yes** (1-line tier/constant in `machines.ts`) |
| **P1** | `MC002` | Jumpstart | `Cost 0`: `+2P, +1M, +1 Discard Drone` (`2` exit DMG) | `Cost 0`: `+2P, +1M` (drop free Drone) *or* `Cost 1P` | Curb 0-cost Turn-1 3-engine + unexhausted Drone burst | **Yes** (if dropping Drone op; **No** if `Cost 1P`) |
| **P1** | `MC013` | Defender | `Cost 1M 2P`, `0/4`, `Store 4`, `S: Set HP to 4` | `Cost 1M 3P`, `Store 3` | Trim `#1` outlier (`88.2%` DrawWR) early wall + battery | **No** (if `Cost 1M 3P` only; **Yes** if `Store 3`) |
| **P1** | `MC004` | Drone Cannon | `Cost 1M 2P`, `0/4`, `S: Destroy 1 Drone -> 2 DMG. Initialize` | `HP 3` (or remove `Initialize`) | Allow counterplay to non-combat burn clock (`88.3%` pacifist WR) | **No** (if `HP 3`; **Yes** if removing `Initialize`) |
| **P1** | `GHR01` | Gene Hunters Rules | *No `[L2]` rule; no `[L4]` rule; 0 draw/Husk sustain* | Add `[L2] GS (Use): Play top of deck as a Husk` & `[L4] D (Auto): Draw 1 more card` | Lift Pure `GH L4` (`22.9%` WR) to match `GH L2` hybrids (`54%` WR) | **Yes** (`geneHunters.ts` / `reducer.ts`) |
| **P1** | `GH012` | Replicating Slimalgae | `LR3`, `Cost A2`, `HP 1`, `DUR 3` | `HP 3` | Stop Pure GH's core `A2` draw engine dying to `1-DMG` pings | **No** (`seedTabs.json` stat only) |
| **P1** | `GH024` | Assimilating Amoeba | `LR3`, `Cost A3`, `0/1` | `Cost A2`, `1/4` | Let combat-survival Absorb payoff survive a battle | **No** (`seedTabs.json` stat/cost only) |
| **P2** | `GH019` | Queen Beever | `LR3`, `Cost A2`, `1/3` | `Cost A1`, `1/3` (or `Cost A2`, `1/4`) | Smooth Turn-2 Husk generation in Pure GH | **No** (`seedTabs.json` stat/cost only) |
| **P2** | `AR005` | Fan Favorite | `Cost 8C`, `5/6` (`8C` leave-save) | `Cost 6C`, `5/6` (`6C` leave-save) | Un-strand `94.3%` stranded L3 Arena flagship (`65.5%` PlayWR!) | **Yes** (update `8` → `6` on leave-save hook) |
| **P2** | `AR016` | Crowd-Fueled Fighter | `Cost 8C or 8B`, `3/3` | `Cost 5C or 5B`, `3/3` | Un-strand `87.0%` stranded scaling brawler | **No** (`seedTabs.json` cost only) |
| **P2** | `AR019` | Desperation Dinosaur | `Cost 12B`, `8/10` (self-field wipe) | `Cost 8B`, `8/10` | Make L4 Boo comeback finisher castable (`87.0%` stranded) | **No** (`seedTabs.json` cost only) |
| **P2** | `AR013` | Solo Champion | `Cost 5C`, `3/5` (sidelines own Front) | `Cost 4C`, `5/6` | Reward solo-Front restriction (`93.0%` stranded, `33%` PlayWR) | **No** (`seedTabs.json` stat/cost only) |
| **P2** | `RA005` | Immortal Mausoleum | `Cost B2`, `4 HP` | `Cost B1`, `4 HP` | Reduce 3-card deployment tax on `19%` DrawWR mill/heal building | **No** (`seedTabs.json` cost only) |
| **P2** | `RA028` | Desecrated Grounds | `Cost B2`, `4 HP` | `Cost B1`, `5 HP` | Make defensive Reanimators building affordable vs. aggro | **No** (`seedTabs.json` stat/cost only) |
| **P2** | `RA009` | Soul Arena | `Cost B2`, symmetrical first-minion-death topdeck Return | `Cost B1` & optional / friendly-only Return | Stop helping enemy attackers return + denying own graveyard | **Yes** (if changing passive trigger; **No** if `Cost B1`) |
| **P2** | `CN022` | Time Thief | `Cost 3CN`, `1/3`, mandatory `-3 DUR` on first Heralded ally | `Cost 2CN`, `2/3`, optional `"you may"` DUR siphon | Fix `-11.6%` DrawΔ self-Herald sabotage | **Yes** (if making siphon optional; **No** if `2CN, 2/3`) |
| **P3** | `SR021` | Repeater | `Cost 3MP`, `2 HP` | `Cost 2MP`, `3 HP` | Smooth 5–6 MP total first-use hurdle (`-6.0%` DrawΔ) | **No** (`seedTabs.json` stat/cost only) |
| **P3** | `SR015` | Lockdown | Slot-index mark (`1MP`, `Drain 1` / `Drain 4` repeat) | Target opposing card lock (`1MP`, `SPD 2`, `Drain 2`, Repliable) | Fulfill designer goal removing slot `#` bookkeeping | **Yes** (`sorcerers.ts` rework) |
| **P3** | `ZL017` / `ZL029` | Zal Monolith / Subjugate | `Cost T+2` (`-12.1%` DrawΔ / `0%` PlayWR) | `Cost T+1` | Make Pure-Zal / low-Tax control tools playable | **No** (`seedTabs.json` cost only) |
| **Keep** | `ZLR01` | Zal L4 Starting Hand Rule | `If declared L4, draw 1 less card to start` | **Keep As-Is (No Change)** | Validated by 5-pair A/B matrix (`T=1` L4 check; Ramp/RA +Zal win H2H!) | **No** |
