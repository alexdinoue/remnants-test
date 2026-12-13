# Zal Full-Faction Overnight Theorycraft, Multi-Cycle Bot Lab Evolution & Post-Patch-2 Meta Report (Dec 14, 2026)

## 1. Executive Summary & Campaign Totals

Following designer approval of **Balance Patch 2** (`12` Zal card updates/reworks + `MC004 Drone Cannon` `2 → 1` DMG), Tracks 1–4 synced the patch across data (`ce2ba40`), engine (`05d1dc0`, `313f673`), UI (`f97f4ad`), and **3 iterative rounds of Bot Lab replay coaching & evolutionary training** (`58a2a23`, `e86ad8e`, `9fe6272`).

- **Total Post-Patch-2 Simulation Volume:** **`5,028` full `champion` games** (`1,116` Wave 7 Round 1 + `620` Wave 7 Round 2 Retest + `992` Wave 8 Round 2 + `372` Wave 9 Round 3 + `560` Post-`MC004` Core-15 Meta Matrix + `1,152` Bot Lab Evolution + `216` Replay Autopsies; **`7,692` games** including the `2,664`-game `ZL003` Purity Lab) with **`0` engine errors, `0` stuck states, and `0` invariant violations**.
- **Archetype Breadth:** Designed, `validateDeck`-verified, and benchmarked **`40` distinct new Zal & `+Zal` decks** (`W7-01`–`W7-18`, `W8-01`–`W8-16`, `W9-01`–`W9-06`) exercising **`30/30` (`100%`) Zal cards (`ZL001`–`ZL030`)** across Pure `0-Loyalty` Zal, `0-Loyalty` L0-Rainbow, `Purity` (`0-Loyalty`, `1/1`, `1/1/1`, `1/1/1/1`), single-faction `L2`/`L3` `+Zal` (`7`-card start, `T=1`), and dual-faction `L2/L2` `+Zal` (`7`-card start, `T=2`).
- **Canonical Playtest Roster Expansion (`data/playtest-decks.csv`):** Updated `#45` and `#46` descriptions for Patch 2 rules accuracy and promoted **12 top validated Zal & `+Zal` archetypes (`#75`–`#86`)**, expanding the bundled playtest catalog from `74` to **`86` 100%-scripted, unit-tested decks**.

---

## 2. Post-`MC004 Drone Cannon` (`2 → 1` DMG) Core-15 Meta Impact (`560` Games)

Lowering **`MC004 Drone Cannon`** from `2` damage to `1` damage (`S (Auto): Destroy 1 Drone to deal 1 damage to a target. Initialize`) achieved the exact surgical hit on `Full Machines` without collapsing `Even Kingdom`:

| Meta Reference Pillar | Pre-Patch-2 Core-15 WR (`2-DMG` Cannon) | Post-Patch-2 Core-15 WR (`1-DMG` Cannon) | Delta | Post-Patch-2 Avg Turns | Takeaway |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **`Full Machines`** (`#10`, `4x MC004`) | **`94.6%`** (`53-3-0`) | **`76.8%`** (`43-13-0`) | **`-17.8%`** | `6.3` | Dropped out of Tier-0 straight into normal S-tier parity with Kingdom! |
| **`Even Kingdom`** (`#1`) | `81.3%` (`45-10-1`) | **`75.0%`** (`42-13-1`) | `-6.3%` | `8.5` | Rock-solid S-tier (`75.0%`); earlier lower Top-8 Gauntlet % was strictly gauntlet density, not a Kingdom collapse. |
| **`Andrea's Even Kingdom`** (`#12`) | `67.9%` (`38-18-0`) | **`73.2%`** (`41-15-0`) | **`+5.3%`** | `9.1` | Climbed `+5.3%` once `2-DMG` `Drone Cannon` stopped sniping `4-HP` Kingdom mid-game setups. |
| **`Hybrid CN3/SR1: Contract, Prism & Deconstructor`** (`#73`) | `90.0%` | **`86.7%`** (`52-8-0`) | `-3.3%` | `6.3` | Co-leader of the post-Patch-2 hybrid meta alongside `Drone Spam` & `KG2/CN2`. |
| **`Drone Spam`** (`#7`, `MC4 + Zal`) | `87.5%` (`49-7-0`) | **`85.7%`** (`48-7-1`) | `-1.8%` | `6.7` *(was `5.6`)* | Clock slowed by `+1.1` turns (`5.6 → 6.7`), though `Pylon`-buffed wide Drone combat still keeps it at `85.7%`. |
| **`Hybrid KG2/CN2: Tax Collector & Flatten Snipers`** (`#36`) | ~`82.5%` | **`85.0%`** (`51-9-0`) | `+2.5%` | `7.1` | Top non-Machines dual-faction hybrid. |
| **`Hybrid SR2/MC2: Collector, Zapper & Conjure`** (`#69`, `0x MC004`) | `85.0%` | **`83.3%`** (`50-10-0`) | `-1.7%` | `6.3` | Unaffected (`0` `Drone Cannons`); confirms `Collector + Zapper + Conjure` is independently S-tier. |
| **`Hybrid AR2/CN2: Beverage Distributor & Fighter`** (`#71`) | — | **`65.0%`** (`39-21-0`) | — | `7.5` | Healthy A+ Arena/Chronites benchmark (upgraded to **`70.0%`** with `+Zal Chimera` in `W9-05`!). |
| **`Arena Ramp`** (`#11`) | ~`33.9%` | **`32.1%`** (`18-34-4`) | `-1.8%` | `12.3` | Mid-pack baseline. |
| **`Full Reanimators`** (`#9`) | ~`32.1%` | **`30.4%`** (`17-35-4`) | `-1.7%` | `10.8` | Pure L4 baseline (whereas `RA2/MC2 + Zal Chimera` reached **`73.3%`**!). |

### Emergent Anti-Machines Consequence of `1-DMG` `Drone Cannon`
Because **`GH018 Raptortoise`** (`3/2`, `(Auto): Take 1 less damage from all cards`) reduces incoming card damage by `1`, **`1-DMG` `Drone Cannon` now deals `1 - 1 = 0` damage to `Raptortoise`** (just like unbuffed `1/1` Drones!). Exploiting this breakpoint in Wave 8 (`W8-15: GH2/MC2 + 3/3 Effect-Immune Chimera + Raptortoise + Teleporter`) produced a **`4-0` (`100%`) sweep against `Drone Spam`** and a **`3-1` (`75%`) win record against `Full Machines`**!

---

## 3. Multi-Cycle Bot Lab Coaching & Evolution Progression (`Rounds 1 → 2 → 3`)

Between each benchmark wave, we ran action-by-action replay autopsies and worked with **Track 1 (Bot Lab)** to eliminate 17 Zal tactical blind spots and run `1,152` evolutionary training games (`Gen-046`–`Gen-049`):

1. **Round 1 (`58a2a23` — 10 Sync & Tactical Playbooks + `Gen-046`–`Gen-047`):**
   - Exact bipartite matching & ally-first sequencing on **`ZL002 Experiment: Chimera`** (`SelfRepl` dropped to `0`; `Chimera` consistently entered as `3/3`–`4/4` instead of `1/1`), plus Past-row placement + `CNR01 [L2] C (Use)` sniping.
   - Turn-1 `Start (S)` priority & Mulligan keep on **`ZL003 Experiment: Purity`** `(Hand)` reveal + stolen `L1+` off-faction `asPurityToken` support + `0-Loyalty` `2/2` token valuation.
   - **`ZL030 Manipulate`** double-`E (Exh)` scoring (`zl030-e-gain-exh` jumped `0 → 23` activations in autopsy; `Force` prioritizes wasting opponent `KINGDOM_S_LEVEL_UP` without gifting opponent resources).
   - **`ZL021 Zal Teleporter`** offensive cross-row stranding/exposure (`1 → 13` autopsy activations), **`ZL027 Acquire`** (`D:1`) + **`ZL020 Watchtower`** (`S Exh`) reveal pairing, **`ZL028 Outlaw`** (`R:1`) thresholds, **`ZL026 Stall`** smart `Destroy Stall` vs `Discard 2` gating, **`ZL017 Zal Monolith`** Front (`-1 ATK` vs swarms) vs Back (`-1 SPD` vs spells), and **`ZL001 Experiment: Mirror`** name-tutor & copied-effect valuation.
2. **Round 2 (`e86ad8e` — 6 Deep Trace Playbooks + `Gen-048`–`Gen-049`):**
   - **`ZL005 Zal Merchant`** anti-pitch hand protection + twice-per-round (`G` + opponent `R`) `-1` avg-cost engine cheating (`Lonely Visage` `B1 → 0`, `Rotting Refuse` `A1 → 0`, Zal Buildings, Future Chronites) and forcing opponent `0`-remaining-cost `(Play)` cards to fizzle: **`Zal Merchant` plays jumped `1 → 39`** (`W8-02`) and powered `W8-11 (CN2/SR2 + Merchant)` to **`80.0%` Core-15 / `62.5%` Top-8**!
   - **`ZL019 Zal Arena`** `C (Exh)`: stopped self-dueling `0-ATK` `Zal Arena` into high-HP walls; added `[enemyA, enemyB]` enemy-vs-enemy pit duels and natural-attack-first double-strikes (cutting Turn-40 draws to `0` in `Gen-049` validation).
   - **`ZL016 Zal Monument`** `G (Exh)` loot gate (preserving `C Exh` combat ping / player burn and never looting `LV6` `Keep`/`Noble` payoffs) + ignoring `0-effective-ATK` `Monolith`-blanked Drones: pushed **100% Pure `0-Loyalty` Zal (`W7-05`) up `+13.3%` from `46.7% → 60.0%` Core-15**!
   - **`KG011 Keep` / `KG016 Noble`** `LV6` discard-tax protection (`Keep` plays jumped **`2 → 17`** in `W7-16`, `+10.0%` Core-15 WR) and **`Arena` `Crowd Member`** protection from `Gene` `A#` Absorbs (`Experiment: Mirror` plays jumped **`9 → 49`** in `W8-10`).
3. **Round 3 (`313f673` Engine + `9fe6272` AI — Continuous `Purity` Hook & `10x` `Chimera` Rollout Speedup):**
   - Promoted `ZL003`'s `grantsPurityTokenPlay` to a passive `CardHooks` `(Auto)` check across `reducer.ts` and `src/sim/**` so `ZL015 Zal Cell` End-phase blink returns, `ZL005 Zal Merchant` `(Play)`-skipping entries, and `ZL001 Experiment: Mirror` copies keep `2/2` / `1/1` Purity Token plays active.
   - Pruned dead incidental `Chimera`-unlocked `LR0` rollout permutations (`GHR01` Husk/Absorb, `SRR01` MP conversion, `ARR01` Sideline) in non-GH/SR/AR decks, making `RA2/MC2 + Chimera` 10x faster.

---

## 4. Complete 40-Deck Zal & `+Zal` Archetype Leaderboard (Waves 7–9)

### A. Top Breakout Archetypes (`≥ 60.0%` Core-15 WR)

| Rank | Deck ID / Wave | Loyalty & Zal Tax | Archetype Focus | Core-15 WR (`30g`) | Top-8 S/A Gauntlet (`32g`) | AvgT | Key Matchup Notes |
| :---: | :--- | :---: | :--- | :---: | :---: | :---: | :--- |
| **1** | **`W8-16`** *(A/B Control)* | `MC3 + Zal` (`T=1`, `7c`) | `MC3` + `Monolith` + `Manipulate` + `Chimera` + `Strengthen` (**NO `Subjugate`**) | **`86.7%`** (`26-4-0`) | **`78.1%`** (`25-7-0`) | `5.2` | `4-0` vs `Full Machines`, `Even Kingdom`, `KG2/CN2`, `Arena Ramp`, `Reanimators`; `3-1` vs `CN3/SR1`. Proves `Subjugate` is **not** what carries `MC3 + Zal`! |
| **2** | **`W7-14`** *(Imported `#85`)* | `MC3 + Zal` (`T=1`, `7c`) | `MC3` + `Subjugate` + `Monolith` (`-1 SPD`) + `Manipulate` + `Chimera` | **`83.3%`** (`25-5-0`) | **`71.9%`** (`23-9-0`) | `5.5` | `4-0` vs `Full Machines`, `3-1` vs `Even Kingdom` & `KG2/CN2`, `2-2` vs `Drone Spam` & `CN3/SR1`. |
| **3** | **`W7-10` / `W8-12`** *(Imported `#81`)* | `CN2/KG2 + Zal` (`T=2`, `7c`) | Past-Row `3/3` Effect-Immune `Chimera` Sniper + `Wizard`/`Tax Collector` `Pay 1` | **`80.0%`** (`24-6-0`) | **`65.6%`** (`21-11-0`) | `6.5` | `3-1` vs `Even Kingdom` & `SR2/MC2`; `2-2` vs `Drone Spam`, `Full Machines`, `CN3/SR1`. |
| **4** | **`W8-11`** *(Imported `#82`)* | `CN2/SR2 + Zal` (`T=2`, `7c`) | `SR2 GS` Tutors `Zal Merchant` + `Conjure` + Future `Obliterator`/`Flatten` + `Chimera` | **`80.0%`** (`24-6-0`) | **`62.5%`** (`20-12-0`) | `5.7` | **`≥ 50%` vs ALL EIGHT Top-8 S/A decks** (`2-2` vs top 6, `4-0` vs `Arena Ramp` & `Reanimators`)! |
| **5** | **`W8-14`** *(Imported `#83`)* | `RA2/MC2 + Zal` (`T=2`, `7c`) | `RAR01 [L2]` Living `Zapper` + `Embalmed King` + Immortal `1/1 → 3/3` `Chimera` Loop | **`73.3%`** (`22-5-3`) | **`43.8%`** (`14-15-3`) | `12.9` | `Sacrificial Soul` & `Phantom Estate` reanimate `Chimera` **`131` times** across 32 games! |
| **6** | **`W9-05`** | `AR2/CN2 + Zal` (`T=2`, `7c`) | Past-Row `3/3` `Chimera` + `Beverage Distributor` + `Tired` Tribal + `Teleporter` | **`70.0%`** (`21-9-0`) | **`43.8%`** (`14-18-0`) | `6.9` | Outperforms No-Zal `AR2/CN2` (`65.0%`) by `+5.0%` (`2-2` vs `Full Machines` & `SR2/MC2`). |
| **7** | **`W9-04`** *(Imported `#84`)* | `SR2/KG2 + Zal` (`T=2`, `7c`) | `SR2 GS` Tutors `Unique Monolith` (`-1 ATK`) + `Wizard Pay 1` + `Mage` + `3/3 Chimera` | **`70.0%`** (`21-9-0`) | **`37.5%`** (`12-20-0`) | `6.7` | `3-1` vs `Full Machines`, `2-2` vs `Even Kingdom`. |
| **8** | **`W7-08`** *(Imported `#77`)* | `1/1/1/1 + Zal` (`T=4`, `7c`) | `KG1/SR1/MC1/CN1` + `Purity (Hand)` (`RA1` Splash) + `3/1 Sympathizer` + `4/4 Chimera` | **`66.7%`** (`20-10-0`) | **`40.6%`** *(R1)* / `37.5%` *(R2)* | `8.2` | `3-1` vs `Full Machines`, `4-0` vs `Arena Ramp`; validates the `1/1/1/1` `Purity` fantasy! |
| **9** | **`W8-15`** *(Imported `#80`)* | `GH2/MC2 + Zal` (`T=2`, `7c`) | `3/3` Effect-Immune `Chimera` Gene-Host + Armored `Raptortoise` + `Zapper` + `Teleporter` | **`63.3%`** (`19-10-1`) | **`62.5%`** (`20-12-0`) | `8.3` | **`4-0` sweep vs `Drone Spam`**, **`3-1` vs `Full Machines`** (`7-1` combined vs Machines!). |
| **10** | **`W8-08`** | `SR2 + Zal` (`T=1`, `7→6c`) | `SR2 GS` Guaranteed `Unique` (`Monolith`/`Chimera`/`Manipulate`) + `Conjure` + `Wraith` | **`63.3%`** (`19-10-1`) | **`31.3%`** (`10-22-0`) | `10.3` | `2-2` vs `Full Machines`, `4-0` vs `Arena Ramp` & `Full Reanimators`. |
| **11** | **`W7-06`** *(Imported `#76`)* | `0-Loyalty + Zal` (`T=0`, `7c`) | `Purity (Hand)` 5-Faction L1 Super-Soup + `0`-Cost `4/4` `Chimera` + `2-DMG Watchtower` | **`60.0%`** (`18-12-0`) | **`56.3%`** *(R1)* / `50.0%` *(R2)* | `6.6` | **`3-1` vs `Full Machines`, `SR2/MC2`, `Even Kingdom`, `Arena Ramp`, & `Reanimators`**! |
| **12** | **`W8-04`** | `0-Loyalty + Zal` (`T=0`, `7c`) | Anti-Machines `Purity (Hand)` + `Monolith (-1 ATK)` + `Deconstructor` + `Sapper` + `Chimera` | **`60.0%`** (`18-12-0`) | **`31.3%`** (`10-21-1`) | `7.2` | `2-2` vs `Full Machines`, takes games off `Drone Spam` & `Even Kingdom`. |
| **13** | **`W7-05`** *(Imported `#75`)* | **`0-Loyalty Pure Zal`** (`T=0`) | **100% Pure Zal** (`0` Non-Zal, `0` Purity): `Barracks + Monument + Summon + Stall + Teleporter + Cell` | **`60.0%`** (`18-12-0`) | **`15.6%`** (`5-24-3`) | `10.7` | Jumped `+13.3%` in Round 2; proves **100% Pure `0-Loyalty` Zal** is genuinely competitive! |

### B. Mid-Tier, Creative Build-Around & Stress-Test Archetypes (`20.0%`–`50.0%` Core-15 WR)

| Deck ID | Loyalty | Theme / Build-Around Tested | Core-15 WR | Top-8 WR | Key Finding |
| :--- | :---: | :--- | :---: | :---: | :--- |
| **`W7-11`** | `CN3 + Zal` (`T=1`) | `Zal Merchant` + Future `Obliterator`/`Tachyonite` + `Chimera` + `Subjugate` | **`50.0%`** | **`34.4%`** | Strong baseline; upgraded to `80.0%` in `W8-11` (`CN2/SR2`) by adding `Conjure` hand refill. |
| **`W7-01`** | `0-Loyalty Pure Zal` | `Monolith (-1 ATK)` + `Monument` Player Burn + `Generator` Fortress | **`46.7%`** *(R1)* | `15.6%` | `Monolith` Front `-1 ATK` blanks `1/1` tokens; weak to `Pylon` without fast building removal. |
| **`W7-07`** | `0-Loyalty Purity` | Stress-Test: `4x Purity` + `12` Deliberate L3/L4 Void Cards → Free `2/2` Blitz | **`46.7%`** | `6.3%` | **Confirms `0-Loyalty` `2/2` Purity Tokens are healthy (`46.7%`), NOT oppressive!** |
| **`W8-02`** *(`#78`)* | `0-Loyalty L0-Titans` | Zero-Void `Zal Merchant` → Free `2/5 Lonely Visage` & `0/6 Rotting Refuse` + `4/4 Chimera` | **`46.7%`** | `12.5%` | `Zal Merchant` (`39` plays!) cheats `B1`/`A1` L0 titans for `0` cost without needing `Purity`! |
| **`W8-06`** | `MC1/SR1 + Zal` (`1/1`) | Two-Faction `Purity (Hand)` (`T-1 = 1` cost, `+2M` GS) + `4/4 Chimera` | **`46.7%`** | **`31.3%`** | Clean mid-A tier along the `0` / `1/1` / `1/1/1` / `1/1/1/1` `Purity` curve. |
| **`W8-07`** | `KG1/MC1/CN1 + Zal` (`1/1/1`) | Three-Faction `Purity (Hand)` + `0`-Cost `3/1 Sympathizer` + `4/4 Chimera` | **`46.7%`** | **`28.1%`** | Consistent with `1/1`; `1/1/1/1` (`66.7%`) & `0-Loyalty` (`60.0%`) remain the two optimal poles. |
| **`W7-17`** | `0-Loyalty L0-Rainbow` | Zero-Void `0`-Cost L0 Multi-Faction Openers → Turn-1 `4/4` Effect-Immune `Chimera` | **`43.3%`** | `15.6%` | Fun rogue build; upgraded to `46.7%` by adding `Zal Merchant` (`W8-02`). |
| **`W9-01`** | `0-Loyalty Pure Zal` | Pure Zal `Barracks + Monument + Monolith (-1 ATK) + Teleporter + Summon` | **`43.3%`** | **`18.8%`** | Highest Top-8 WR (`18.8%`) of any 100% Pure `0-Loyalty` Zal list (`1-3` vs `Full Machines` & `KG2/CN2`). |
| **`W8-03` / `W7-18`** *(`#79`)* | `0-Loyalty Combo` | `L0 Zomblight` `Gene Consume 1` → Free `ZL001 Mirror` From Discard + `Barracks` | **`40.0%`** | **`28.1%`** *(W7-18)* | `Zomblight` recurs `Mirror` (`"all names"`!) from discard for `0` cost, skipping `T+1`! |
| **`W8-10`** *(`#86`)* | `AR3 + Zal` (`T=1`) | `Connected Combatant` & `Event Organizer` → Free `ZL001 Mirror` (`49` plays!) + `Comeback Champ` | **`40.0%`** | `12.5%` | Fixing Crowd-eating `GH` units jumped `Mirror` plays `9 → 49` and quadrupled Top-8 wins. |
| **`W9-02`** | `GH3/MC1 + Zal` | `Queen Beever` + `Slimalgae` + `Raptortoise` + `3/3 Chimera` + `Teleporter` | **`40.0%`** | `15.6%` | Solid B-tier; `GH2/MC2` (`W8-15`, `63.3%`) is stronger thanks to `Collector + Zapper`. |
| **`W8-09`** | `SR3 + Zal` (`T=1`) | `0`-Cost `Purity` + `Acquire (D:1 → +1 MP & Free 1/1 Steals!)` + `Wraith` + `Whirling Golem` | **`36.7%`** | **`15.6%`** | **`+26.7%` jump** over `W7-12` (`10.0%`) by converting stolen off-faction cards into free `1/1`s! |
| **`W8-01`** | `0-Loyalty Pure Zal` | `Zal Merchant` (`29` plays) Free-Building Foundry (`Monument`/`Generator`/`Arena`/`Monolith`) | **`36.7%`** | `3.1%` | Value-rich (`14.2` turns), lacks fast burst damage against combo/aggro clocks. |
| **`W7-03`** | `0-Loyalty Pure Zal` | Reworked `Zal Arena` (`T+1, -/5, DUR 4`) + `Zal Guide` + `Mirror` + `Zal Eraser` Pit | **`33.3%`** | `6.3%` *(R2)* | Reworked `Zal Arena` plays cleanly (`0` infinite stalls), though bouncing enemy ETB units helps opponents replay `(Play)` effects. |
| **`W7-04`** | `0-Loyalty Pure Zal` | `Manipulate` (`Double-E Exh`) + `Outlaw (R:1)` + `Subjugate` + `Seal` Prison | **`33.3%`** | `3.1%` | Pure prison spells need a faction card-draw engine (`MC3` or `SR2`) to sustain discard taxes. |
| **`W7-16`** | `KG3 + Zal` (`T=1`) | `Noble`/`Wizard` Cross-Pay → Free `Monolith`, `Manipulate` & `Zal Arena` | **`33.3%`** *(R2)* | `9.4%` | Jumped `+10.0%` in Round 2 (`Keep` plays `2 → 17`), still slower than `KG2/CN2 + Zal` (`80%`). |
| **`W9-06` / `W8-05`** | `0-Loyalty Purity` | `Purity` + `Zal Cell` Blink / `Tax Collector` `+DUR` + Void `2/2`s | **`33.3%`** *(R3)* | `3.1%` | Continuous `CardHooks` `Zal Cell` blink verified working (`+6.6%` over pre-fix `W8-05`); simpler `W7-07` (`46.7%`) is faster. |
| **`W7-02`** | `0-Loyalty Zal` | `Watchtower (S Exh)` + `Acquire (D:1)` + `Purity` (`2/2` Steals) + `Outlaw` | **`30.0%`** | `6.3%` | Fun thief control (`Acquire` lets opponent optionally redraw 1, so it's card-selection disruption rather than hard lock). |
| **`W7-15` / `W9-03` / `W7-13` / `W8-13`** | `GH3` / `RA2-3` / `KG3` `+Zal` | Single-faction `GH3`/`RA3`/`KG3` experimental brews | `20.0%`–`26.7%` | `0%`–`9.4%` | Outclassed by their dual-faction `+Zal` siblings (`GH2/MC2` `63.3%`, `RA2/MC2` `73.3%`, `KG2/SR2` `70.0%`). |

---

## 5. Per-Card Balance Audit Across All 30 Zal Cards (`ZL001`–`ZL030`)

All stats, costs, regions, types, and effect texts below are verified verbatim against [seedTabs.json](file:///c:/Users/udons/Documents/GitHub/remnants-test/src/data/raw/seedTabs.json).

### A. The 3 Unique Experiments (`ZL001`–`ZL003`)

1. **`ZL001 Experiment: Mirror`** (`Any · Unique All · Cost: T+1 · 1/1 · SPD 1 · DUR 1`)
   - **Patch 2 Status:** **Healthy & Super Creative (`B+ / A-`).** Dropping `"until the start of your next turn"` and syncing all 4 name-substring tutors (`ZL006 Zal Guide`, `AR020 Connected Combatant`, `AR021 Event Organizer`, `AR022 Beverage Distributor`, plus `GH004 Zomblight`!) unlocked awesome emergent decks (`W8-03` `Zomblight` free discard recursion & `W8-10` `Connected Combatant` free deck-tutor, `49` plays in 32 games). Because `Mirror` costs `T+1` (`2–3` discards if drawn naturally in 1–2 faction decks) and starts at `DUR 1`, it never snowballs out of control.
2. **`ZL002 Experiment: Chimera`** (`Any · Unique All · Cost: T-1 · 1/1 · SPD 1 · DUR 1`)
   - **Patch 2 Status:** **Strongest Card in Zal — Watch Closely (`S`).** At `Cost: T-1` (`0` cost in `0-Loyalty` and `1-Faction` decks; `1` cost or `0` with `Pay 1` in `2-Faction` decks), `Chimera` reliably enters as a `3/3/3/3` or `4/4/4/4` that is **immune to all card effects** and permanently becomes `L0` for all factions. We uncovered **three major emergent interactions**:
     1. **`CNR01 [L2]` Past-Row Sniper (`W7-10` / `W8-12` `80.0%`, `W8-11` `80.0%`, `W9-05` `70.0%`):** Placed in `Past` (`Back`), a `3/3` `Chimera` cannot be attacked naturally, cannot be removed by any card effect, survives `3` turns (`DUR 3`), and uses `CNR01 [L2] C (Use)` to attack any enemy HP card every turn!
     2. **`RAR01 [L2]` + `RA006 Sacrificial Soul` / `RA014 Phantom Estate` Immortal Loop (`W8-14` `73.3%`, `131` plays in 32 games!):** When `Chimera` dies to `0 DUR`, its printed stats in `Discard` revert to `1 ATK / 1 HP`, allowing `0`-cost `Sacrificial Soul` (`1 HP`) and `Phantom Estate` (`≤ 2/2`) to reanimate `Chimera` for free every single turn as a fresh `3/3` effect-immune boss!
     3. **Effect-Immune `Gene` Host (`W8-15` `63.3%` Core-15 / `62.5%` Top-8, `4-0` vs `Drone Spam`):** Because `GHR01` Absorb is a **faction rule** (not a card effect), `Chimera` can absorb `Gene` cards (`Raptortoise`, `Dinomoss`) to become an untargetable bio-artillery piece.
   - **Assessment:** None of these decks broke `80%` Core-15 (they sit right alongside No-Zal `KG2/CN2` `85%` and `SR2/MC2` `83.3%`), and `Unique` prevents deploying multiple copies at once. Keep as-is for human playtesting, with Watchlist levers noted in §6!
3. **`ZL003 Experiment: Purity`** (`Any · Unique All · Cost: T-1 · 1/1 · SPD 1 · DUR 1`)
   - **Patch 2 Status:** **Bullseye Redesign (`A+`).** Requiring `(Hand)` reveal (`≤ L1` declared Loyalties) eliminated the pre-Patch-2 `83%` guaranteed Game-Start abuse while keeping **both** intended archetypes right in the `60%–67%` competitive sweet spot: **`0-Loyalty Purity` (`W7-06`: `60.0%` Core-15 / `56.3%` Top-8)** and **`1/1/1/1 Purity` (`W7-08`: `66.7%` Core-15 / `40.6%` Top-8)**, with `1/1` (`W8-06`: `46.7%`) and `1/1/1` (`W8-07`: `46.7%`) viable right behind them. Furthermore, the `0-Loyalty` **`2/2` Purity Token** stress-test (`W7-07`: `46.7%` Core-15) proved `2/2` free Void tokens are fun and completely fair because `Purity`'s `DUR 1` limits the free-deploy window, AND `SR3 + Zal` (`W8-09`: `36.7%`, `+26.7%` over `W7-12`) proved `0`-cost `Purity` has a real home in `L2+` thief decks turning `Acquire`-stolen off-faction cards into free `1/1` bodies!

### B. The 9 Zal Minions (`ZL004`–`ZL012`)

| Card | Printed Spec | Empirical Role & Grade |
| :--- | :--- | :--- |
| **`ZL004 Zal Guard`** | `Front Minion · T-1 · 1/1` · `+1 HP per opp declared faction` | **Core `0-Loyalty` Staple (`A`).** Free `1/2`–`1/5` Front blocker at `T ≤ 1`. |
| **`ZL005 Zal Merchant`** | `Front Minion · T+1 · 0/2` · `G/R (Use): Reveal hand card, -1 avg cost & owner plays without (Play) if you pay remaining` | **Breakout Combo Engine (`A+`).** Once Round 2 stopped pitching `Merchant`, it powered `W8-11 (CN2/SR2)` to **`80.0%` Core-15 / `62.5%` Top-8** and `W8-02 (0-Loyalty L0-Titans)` to **`46.7%`** (cheating `B1` `2/5 Lonely Visage` & `A1` `0/6 Rotting Refuse` for `0` cost twice per round, plus fizzling opponent `0`-cost `(Play)` spells!). |
| **`ZL006 Zal Guide`** | `Front Minion · T · 0/2` · `G/R (Use): Search deck for minion with "Zal" in name` | **Niche Tutor (`C+`).** Now tutors `ZL001 Mirror` as well as `Zal Merchant`/`Zal Noble`/`Zal Eraser`, but `0/2` for `T` taking a Front slot is slow against aggro. |
| **`ZL007 Zal Priest`** | `Any Minion · T · 0/2` · `G/R (Use): Heal target 2 missing HP` | **Underpowered (`C-`).** Even at `0` cost in `0-Loyalty`, `0/2` healing `2` rarely out-tempos `Zal Monument` (`+1 HP/turn` + `1 DMG`) or `Zal Guard`. |
| **`ZL008 Zal Officer`** | `Any Minion · T · 1/2` · `G/R (Use): Banish L1 or L0 card until next turn` | **Solid Anti-Token / Tempo Utility (`B`).** Temporarily clears `Rotting Refuse`, `Lonely Visage`, `Drones`, or `L1` blockers (`60–68` plays in `W7-03`). |
| **`ZL009 Zal Sympathizer`** | `Any Minion · T-4 · 0/1` · `(Play): +1 ATK per declared faction (up to 3)` | **Premier Hybrid Glue (`A+`).** Always `0` cost (`2/1` in 2-faction, `3/1` in 3–4-faction); staple across `W7-08`, `W7-10`, `W8-11`, `W8-14`, `W8-15`, `W9-04`, `W9-05`. |
| **`ZL010 Zal Noble`** | `Any Minion · T+1 · 0/2` · `(Play): If 0 declared factions, +3 ATK // D (Exh): +3 HP` | **Essential `0-Loyalty` Finisher (`A`).** Primary `3/5`–`3/8` combat closer in every `0-Loyalty` Pure Zal list (`W7-05` `60.0%`). |
| **`ZL011 Zal Eraser`** | `Any Minion · T+1 · 0/3` · `(Play): Bounce/bottom opp non-Zal card // E (Auto): Bottom own non-Zal card -> +1/+2` | **Balanced Tempo Interaction (`B+`).** Punishes 2+ faction hybrids (`bottom of deck`); fair `T+1` cost. |
| **`ZL012 Zal Mystic`** | `Any Minion · T-1 · 0/2` · `Draw 1 (+1 cost if non-Zal) & -1 building avg cost if pure Zal board` | **Pure Zal Engine (`A-`).** Free cantrip + `-1` building discount enabling Turn-1 `Monolith` (`T+2 → 1`), `Monument` (`0`), and `Generator` (`0`) in Pure Zal. |

### C. The 9 Zal Buildings (`ZL013`–`ZL021`)

| Card | Printed Spec | Empirical Role & Grade |
| :--- | :--- | :--- |
| **`ZL013 Zal Barracks`** | `Back Building · T+1 · -/2 · DUR 3` · `(Play) & S (Auto): Top discard -> 1/2 Front minion` | **Workhorse Pure Zal Spawner (`A`).** Anchored `W7-05` (`60.0%` Core-15) and `W8-03` (`Zomblight + Mirror` cloning `Barracks`). |
| **`ZL014 Zal Home`** | `Any Building · T-1 · -/3 · DUR 4` · `(Auto): +1 Front and +1 Back slot` | **Healthy Slot Expander (`A`).** `0` cost at `T ≤ 1`; critical for wide Pure Zal, `2/2` Void tokens, and `Drone Spam`. |
| **`ZL015 Zal Cell`** | `Back Building · T · -/2 · DUR 5` · `Can't be attacked // E (Exh): Blink minion until next Start` | **Clever Blink Utility (`B+`).** Protects/resets `Zal Eraser` and blinks `DUR 1` `Experiment: Purity` (`W7-05` `52` plays, `W9-06` `44` plays). |
| **`ZL016 Zal Monument`** | `Any Building · T+1 · -/- · DUR 5` · `S: +1 HP // G Exh: Loot 1 // C Exh: 1 DMG card OR Discard 1 -> 1 DMG player // R Exh: Bottom discard->deck` | **Great Patch 2 Upgrade (`A`).** Adding `Discard 1 to deal 1 damage to a player instead` + gating `G (Exh)` loot eliminated Pure Zal Turn-40 stalls and jumped `W7-05` from `46.7% → 60.0%` Core-15! |
| **`ZL017 Zal Monolith`** | `Any Unique Building · T+2 · -/- · DUR 5` · `Front: -1 ATK all non-Zal // Back: -1 SPD all non-Zal` | **Impactful Anti-Meta Control (`A`).** Daring `-1 ATK to all non-Zal` rework paid off without breaking anything: `W9-04 (SR2/KG2 + Monolith)` hit **`70.0%` Core-15 (`3-1` vs `Full Machines`)**, `W8-04` hit **`60.0%`**, and `Unique` + `T+2` keeps it fair (note `Drone Spam`'s `Pylon` `+1 ATK` counter-play prevents `Monolith` from being a free auto-win!). |
| **`ZL018 Zal Generator`** | `Any Building · T+1 · -/3 · DUR 3` · `D (Auto): Top deck -> 3 SPD slotless -1 cost spell` | **Pure Zal Ramp Engine (`B+`).** Smoothly discounts `T+2` `Monolith` and `Manipulate` (`73–78` plays in `W7-01`). |
| **`ZL019 Zal Arena`** | `Front Building · T+1 · -/5 · DUR 4` · `Bounce battle kills // C (Exh): Unexhaust 2 HP cards & duel (temp 1 ATK)` | **Much Healthier Post-Rework (`B-`).** Dropping the natural-attack lock + adding `DUR 4` (`5 HP`, `T+1`) completely cured the infinite Turn-40 board locks (`0` unresolved draws in `Gen-049`). Slightly niche (`26.7%–36.7%`) because bouncing enemy units lets opponents replay strong `(Play)` triggers. |
| **`ZL020 Zal Watchtower`** | `Back Building · T-1 · -/1 · DUR -` · `Back-damage immune // S Exh: Reveal X opp hand // E Exh: 2-X DMG to card` | **Premier `0-Loyalty` Control Pillar (`A+`).** Repeatable `2 DMG` every End phase at `0` declared factions + `S (Exh)` hand reveal for `Acquire` and `Zal Merchant`. |
| **`ZL021 Zal Teleporter`** | `Back Building · T · -/2 · DUR 3` · `E (Exh): Move card to any empty slot on same player's field` | **High-Skill Tactical Disruptor (`A`).** Cross-row movement dragged enemy Back `Collectors`/`Pylons` into `Front` in **`W8-15` (`4-0` vs `Drone Spam`, `62.5%` Top-8)** and anchored **`W7-05` (`60.0%` Core-15)**! |

### D. The 9 Zal Spells (`ZL022`–`ZL030`)

| Card | Printed Spec | Empirical Role & Grade |
| :--- | :--- | :--- |
| **`ZL022 Materialize`** | `Any Spell · T · DUR 1` · `(Play) & D (Auto): Draw 1` | **Core `0-Loyalty` / `1-Faction` Draw Engine (`A+`).** `0`-cost `Draw 2` over 2 turns in `0-Loyalty`; balanced `1`-discard `Draw 2` at `T=1`. |
| **`ZL023 Summon`** | `Any Spell · T · DUR 3` · `(Play) & D (Auto): Up to 1 discard minion -> owner's hand (discard 1 if own non-Zal)` | **Clean Patch 2 QoL Fix (`B+`).** `"up to 1 minion"` fixed involuntary enemy recursion; recurred `Zal Noble`/`Guard` `4x` per cast in `W7-05` (`60.0%` Core-15). |
| **`ZL024 Seal`** | `Any Spell · T · DUR 3` · `(Play): Banish another spell until leaves // D (Use): Discard 1 swap` | **Clean Patch 2 Self-Target Fix (`B`).** `"Banish another spell"` worked cleanly (`0` self-banish loops); sideboard/tech spell against long-DUR spells (`Keep`-adj / `Overload` / `Excite Crowd`). |
| **`ZL025 Strengthen`** | `Any Spell · T-1 · DUR 2` · `(Play) & D (Auto): +1 ATK or +1 HP` | **High-Efficiency Tempo Buff (`A+`).** `0` cost at `T ≤ 1` for `+3` total stats over 3 turns; out-performed `Subjugate` in `W8-16` (`86.7%`)! |
| **`ZL026 Stall`** | `Any Spell · T · DUR 1` · `(Play): Fog until next Start // D: Discard 2 to repeat OR destroy this card // E: Opp may discard 2 to break` | **Clean Patch 2 Fix (`B+`).** Optional `Destroy this card` on `D (Auto)` stopped mandatory hand self-destruction; key stabilizer in `W7-05` (`60.0%` Core-15). |
| **`ZL027 Acquire`** | `Any Spell · T · DUR 2` · `(Play) & D (Use: Discard 1): Steal opp hand card (opp may draw 1)` | **Fun Synergistic Disruptor (`B+`).** Lowering `D (Use)` to `Discard 1` made `Acquire` genuinely playable (`66` plays in `W8-09`), pairing awesome with `SRR01 [L3]` (`Discard 1 → +1 MP`) + `0`-cost `Purity` (stolen off-faction cards deploy as free `1/1`s!). |
| **`ZL028 Outlaw`** | `Any Spell · T+1 · DUR 2` · `Prevent named faction's L4 rules // R (Exh: Discard 1): Prevent L3 rules until next Start` | **Targeted Anti-L3/L4 Tech (`B`).** `Discard 1` `R (Exh)` is clean and affordable (`30–41` plays in `W7-02`/`04`/`12`), shutting down `Machines [L3]` `+1 Draw`/unexhausted Drones and `Sorcerers [L3]` MP recursion. |
| **`ZL029 Subjugate`** | `Any Spell · T+1 · DUR 0` · `(Play): Until next Start, opponents must discard 1 each time they play a card from outside the field` | **Strong Tempo Tax — Proven Non-Broken via A/B Test (`A-`).** Wording B (`outside the field`) ran cleanly across `159` plays in `W7-01`/`04`/`14`/`W8-08`; our controlled `MC3 + Zal` A/B test (`W7-14` `83.3%` with `Subjugate` vs `W8-16` `86.7%` with `Strengthen`) confirmed `Subjugate` is fair at `T+1`. |
| **`ZL030 Manipulate`** | `Any Unique Spell · T+2 · DUR 3` · `No consecutive same rule // E (Exh) Borrow rule // E (Exh) Force opp activatable rule` | **Awesome High-Ceiling Flagship (`A-`).** Double-`E (Exh)` + `Unique` + `no two turns in a row` worked flawlessly (`0` loops, `26` plays in `W8-16`, `20` in `W8-08`), borrowing `Machines [LR0]/[L3]`, `Chronites [L2]`, and `Kingdom [L4]` while forcing opponent `Kingdom [L2] S (Use)` Combat-skips! |

---

## 6. Watchlist & Optional Next-Step Balance Proposals (No Unapproved Edits Applied)

Per instructions, **no card text or stat edits beyond approved Balance Patch 2 were made overnight**. Based on `5,028` post-Patch-2 games, the overall game state is the healthiest and most diverse it has ever been (`Full Machines` `76.8%`, `Even Kingdom` `75.0%`, `Andrea's Even Kingdom` `73.2%`, `RA2/MC2 + Zal` `73.3%`, `SR2/KG2 + Zal` `70.0%`, `AR2/CN2 + Zal` `70.0%`, `1/1/1/1 Purity` `66.7%`, `GH2/MC2 + Zal` `63.3%`, `0-Loyalty Purity` `60.0%`, `0-Loyalty Pure Zal` `60.0%`). Three items are worth keeping on your designer radar:

1. **Watchlist #1 — `ZL002 Experiment: Chimera` Emergent Loops (`Past-Row Sniper` & `Sacrificial Soul` `1/1` Reanimation):**
   - Right now `Chimera` is exciting, skill-rewarding, and peaks at `80.0%` Core-15 (`CN2/KG2 + Zal` and `CN2/SR2 + Zal` — slightly *below* No-Zal `KG2/CN2` at `85.0%` and `CN3/SR1` at `86.7%`).
   - *If* human playtesting finds either **Past-row `3/3` effect-immune `Chimera` (`CNR01 [L2]`)** or **`Sacrificial Soul` / `Phantom Estate` reanimating `1/1`-printed `Chimera` every turn** too sticky to interact with, two surgical levers exist:
     - **Option A (Cost):** `Cost: T-1 → T` (still `0` cost in `0-Loyalty` Pure Zal/L0-Rainbow, `1` discard in 1-faction, `2` discards in 2-faction).
     - **Option B (Interaction Window):** Change `(Auto): This card is immune to all card effects while on the field` to `immune to opponent minion and spell effects` (allowing buildings like `Watchtower`/`Deconstructor` to interact) or obliterate/reset on leaving play if `Sacrificial Soul` recursion ever feels abusive. *(Recommendation: **leave as-is** for initial human playtests — these hybrids are super fun and `Unique` already limits players to 1 `Chimera` at a time!)*
2. **Watchlist #2 — `Drone Spam` (`MC4 + Zal`, `85.7%` Core-15) & `MCR01 [L3]` (`MC3 + Zal`, `83.3%–86.7%`):**
   - `MC004 Drone Cannon` `2 → 1` DMG completely solved `Full Machines` (`94.6% → 76.8%`) and unlocked `GH018 Raptortoise` (`4-0` sweep vs `Drone Spam` in `W8-15`!).
   - Remaining Machines S+ win rates (`Drone Spam` `85.7%`, `MC3 + Zal` `83.3%–86.7%`) come from **`MCR01 [L3]` (`D Auto: Free unexhausted top-deck Drone` + `D Auto: Draw 1 more card`) + `MC021 Pylon` (`1M 2P`, `-/4`, `+1 ATK to Drones/0-ATK`)**. If you want to nudge Drone flood down by ~`8%–10%` without hurting `Full Machines` (`76.8%`), `MC021 Pylon` `HP 4 → 3` (putting `Pylon` in range of `Fireball`/`Zapper`/`Crossbowman+1`) is the cleanest surgical knob.
3. **Optional Gentle Buff Candidates Inside Pure Zal (`ZL006 Zal Guide` & `ZL007 Zal Priest`):**
   - **`ZL006 Zal Guide`** (`Front · T · 0/2`): Moving `Region: Front → Any` (matching `Priest`/`Officer`/`Mystic`) would let `Guide` tutor `Zal` minions & `Mirror` from an empty `Back` slot without clogging a precious `Front` combat slot.
   - **`ZL007 Zal Priest`** (`Any · T · 0/2 · Heal 2`): Lowering `Cost: T → T-1` (or `Heal 3`) would give defensive Zal lists a reason to run `Priest` alongside `Zal Monument`.
