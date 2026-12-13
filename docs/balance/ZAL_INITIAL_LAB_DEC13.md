# Wave 6 Initial Zal Build-Around Lab & Post-Patch-1 Spot Check (Dec 13, 2026)

> **Baseline:** `main` @ `0173df2` (**Balance Patch 1** + `CNR01`/`Clarifications #6`) + `b67cb04` (**Bot Lab Post-Patch-1 Zal & Sorcerers Tactical Coaching**, `248/248` tests green).
> **Goal:** Run 10 Zal build-around decks (`160` pre-coach + `160` post-coach Top-8 S/A Gauntlet games, `0` engine errors) to diagnose bot blind spots on under-tested Zal cards (`Stall`, `Subjugate`, `Acquire`, `Outlaw`, `Zal Arena`, `Manipulate`, `Zal Monolith`, `Zal Monument`, `Zal Merchant`, `Experiment: Mirror`, `Experiment: Chimera`, `Zal Barracks`, `Zal Cell`, `Zal Teleporter`, `Summon`) and check initial viability & fog-lock safety.

---

## 1. Post-Patch-1 Top-8 S/A Spot Check (`b67cb04`)

| Deck | Top-8 S/A Gauntlet WR | Record | Avg Turns | Early Signal |
| :--- | :---: | :---: | :---: | :--- |
| **`Even Kingdom`** (`KG001` card-only `E Exh` splash & `(Hand) Pay 1`) | **`53.6%`** | `15-13-0` (`28g`) | `10.0` | Landed right in the healthy `~50–55%` Top-8 peer band once inevitable `Firestorm` face-burn was removed. |
| **`#62` Pure `GH L4` (`2` Starters, `GH019 Queen Beever` `Any`)** | **`28.1%`** *(up from `25.0%`)* | `9-23-0` (`32g`) | `7.3` | Immediate `+3.1%` Top-8 gain from `Queen Beever` deploying safely in `Back`. |
| **`Full Machines`** (`MC004` 3 HP, `MC013` Heal 2, `MC002` 1P, `MC006` 6P/1 DMG, `MC020` 7P/1 deck Drone) | **`82.1%`** | `23-5-0` (`28g`) | `5.5` | Still top of Top-8 alongside `Drone Spam` (`85.7%`, `24-4-0`, `AvgT=4.4`). |
| **`SR-W4 #10` (`Numb + Lockdown + Regenerate`)** | `15.6%` | `5-27-0` (`32g`) | `7.6` | Reworked `Lockdown (Hand)` & `Numb (Exh)` fired cleanly in replays (`ZL-W6 #7` jumped `6.3% → 18.8%`). |

---

## 2. Wave 6 Zal Build-Around Decks (Pre-Coach `0173df2` vs Post-Coach `b67cb04` vs Top-8 S/A Gauntlet)

*(Note: The 8-deck Gauntlet is the toughest S/A benchmark in the game — `Drone Spam`, `Full Machines`, `KG2/CN2`, `Even Kingdom`, `Agro AR/KG`, `Full Chronites`, `Arena Ramp`, `Full Reanimators` — where baseline `#14 Full Zal` scored ~`12–25%` on Core-15 and `<10%` on Top-8.)*

| Deck | Build-Around Focus | Pre-Coach WR (`16g`) | Post-Coach WR (`16g`) | Avg Turns (Post) | Notable Top-8 Wins (Post-Coach) |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **`ZL-W6 #6` (`CN3 + Zal`, `T=1`)** | `ZL005` Zal Merchant + `CN057/058` + `ZL029` Subjugate | **`50.0%`** (`8-8-0`) | **`37.5%`** (`6-10-0`) | `6.4` | **`2-0` vs `Even Kingdom`**, `1-1` vs `KG2/CN2`, `1-1` vs `Arena Ramp`, `2-0` vs `Full Reanimators` |
| **`ZL-W6 #7` (`SR3 + Zal`, `T=1`)** | **Double-Fog Lock Test:** `Enshroud + Stall + Subjugate + Lockdown + Numb` | `6.3%` (`1-15-0`) | **`18.8%`** (`3-13-0`, **3x!**) | **`7.7`** | `1-1` vs `Arena Ramp`, `2-0` vs `Full Reanimators` (also beat `Drone Spam` in seed-1 pre-coach trace!) |
| **`ZL-W6 #10` (`GH2/AR2 + Zal`, `T=2`)** | `ZL002` Experiment: Chimera + `0`-cost `2/1` Sympathizer + `Zal Cell` | `18.8%` (`3-13-0`) | **`18.8%`** (`3-13-0`) | `5.0` | `1-1` vs `Full Chronites`, `1-1` vs `Arena Ramp`, `1-1` vs `Full Reanimators` |
| **`ZL-W6 #3` (`0-Loyalty Zal`, `T=0`)** | `ZL019` Zal Arena (`—/8`) + `Zal Eraser` + `Officer` + `Priest` + `Guide` | `6.3%` (`0-14-2`) | **`15.6%`** (`2-13-1`, **first wins!**) | `12.4` | **`1-1` vs `KG2/CN2`**, `0-1-1` vs `Arena Ramp`, `1-1` vs `Full Reanimators` |
| **`ZL-W6 #2` (`0-Loyalty Zal`, `T=0`)** | `ZL027` Acquire + `Watchtower` + `ZL028` Outlaw + `Seal` | `18.8%` (`3-13-0`) | `12.5%` (`2-14-0`) | `8.2` | `2-0` vs `Full Reanimators`; took `Even Kingdom` to Turn 16 (`10 HP vs 8 HP`) after Turn-1 `Outlaw -> Kingdom`! |
| **`ZL-W6 #4` (`0-Loyalty Zal`, `T=0`)** | `ZL030` Manipulate + `ZL017` Zal Monolith + `ZL016` Monument | `18.8%` (`3-13-0`) | `12.5%` (`2-14-0`) | `7.5` | `2-0` vs `Full Reanimators` (`1-1` vs `Even Kingdom` pre-coach) |
| **`ZL-W6 #8` (`RA3 + Zal`, `T=1`)** | `RAR01 [L2]` Living Zal + `Zal Merchant` + `Summon` + `2/5` Lonely Visage | `12.5%` (`2-14-0`) | `12.5%` (`2-14-0`) | `8.6` | **`1-1` vs `Even Kingdom`**, `1-1` vs `Full Reanimators` |
| **`ZL-W6 #9` (`KG3 + Zal`, `T=1`)** | `Noble`/`Wizard` Cross-Faction `Pay` → `Manipulate`, `Outlaw`, `Zal Arena`, `Subjugate` | `12.5%` (`2-14-0`) | `12.5%` (`2-14-0`) | `8.9` | **`1-1` vs `KG2/CN2`**, `1-1` vs `Full Reanimators` |
| **`ZL-W6 #1` (`0-Loyalty Zal`, `T=0`)** | **Pure Zal Fog-Tax:** `4x Stall + 4x Subjugate (T+1) + Watchtower + Noble` | `6.3%` (`1-15-0`) | `6.3%` (`1-15-0`) | `8.7` | `1-1` vs `Full Reanimators` (`AvgT=8.7` — zero infinite stall!) |
| **`ZL-W6 #5` (`0-Loyalty Zal`, `T=0`)** | `Experiment: Mirror` + `Chimera` + `Zal Barracks` + `Cell` + `Teleporter` | `0.0%` (`0-16-0`) | `0.0%` (`0-16-0`) | `9.0` | Heavy multi-`T+1` setup overrun by Top-8 aggro/tempo |

---

## 3. Replay Autopsy Findings: Bot Fixes Verified, Remaining Bot Quirks & Real Zal Card Diagnosis

### A. Seven Coached Behaviors Verified Working in Live Replays (`b67cb04`)
1. **`ZL019 Zal Arena` Duel Targeting Fixed:** Stopped dueling two friendly cards (`Scholar` vs own `Zal Arena`) and now pairs `[ownFighter, enemyTarget]` — lifting `ZL-W6 #3` from `0` wins to `2-13-1` (splitting `1-1` with `KG2/CN2`!).
2. **`ZL029 Subjugate` & `ZL026 Stall` Sequencing Fixed:** `ZL-W6 #1` stopped burning `Stall` on Turn 1 into an empty board and stopped emptying its hand to `Stall D (Auto): Discard 2`, instead casting `Subjugate (T+1)` on Turns 1 & 3 and saving `Stall` for live enemy boards.
3. **`ZL028 Outlaw` Turn-1 L4 Lock Fixed:** `ZL-W6 #2` cast `Outlaw -> Name Kingdom` on **Turn 1** against `Even Kingdom` (instead of discarding `Outlaw` to `Zal Noble`), shutting off `Even Kingdom`'s `[L4] Draw 1` and taking `Even Kingdom` to Turn 16 (`10 HP vs 8 HP`).
4. **Stolen Unplayable Card Recycling:** When `ZL027 Acquire` stole `Even Kingdom`'s `L4 Keep` into a `0`-Loyalty Zal hand, the bot cleanly pitched the unplayable `Keep` to its dynamically unlocked `Kingdom LR0 E (Use)` / Zal discard costs!
5. **Patch 1 `SR015 Lockdown (Hand)` & `SR013 Numb (Exh)` Fired Cleanly:** In `ZL-W6 #7`, the bot fired `Lockdown (Hand)` (`sr015-hand-lockdown`) to cancel/silence an enemy engine AND replied during `Drone Spam`'s Combat phase with `Numb (Exh)` to exhaust `4` enemy `1-HP` attackers, tripling `ZL-W6 #7` (`6.3% → 18.8%`).

### B. Three Remaining Bot / Rules Nuances Uncovered in Post-Coach Replays
1. **`Sorcerers [L3]` Prematurely Converting Active Multi-Turn Spells (`Materialize`) to MP (`ZL-W6 #7`):** Right after playing `ZL022 Materialize` (`DUR 1`, which triggers a second `Draw 1` on `D Auto` next turn!), `SRR01 G/R (Use): Field -> MP` converted `Materialize` into MP on the same turn before its `D (Auto)` second draw fired.
2. **`ZL005 Zal Merchant` vs Chronites `[L2+]` Dual-Faced Hand Cards (`ZL-W6 #6`):** Under `CNR01 [L2]`, Chronites cards in hand may be treated as either their Past or Future selves for effects, whereas `ZL005 Zal Merchant` currently only inspects the raw Past face (`CN057 Respawner`, `Cost 0`) in hand rather than offering the Future face (`CN058 Obliterator`, `Cost 2CN` with downside `(Play)`).
3. **`Pay 2` (`Noble`) Holding for `T+2` (`Manipulate`) in `KG3 + Zal` (`ZL-W6 #9`):** On Turn 1, `KG3 + Zal` cast `Subjugate` (`T+1 = 2` discards, pitching one `Manipulate` + `Strengthen`) before `LV2 Noble` came online on Turn 2, leaving too few hand cards (`2` cards) to cast the second `Manipulate` (`T+2 = 3` discards without `Noble` in play).

### C. Core Game-Design Takeaways on Zal (`T` Economy & Fog Safety)
1. **`Stall + Subjugate` Fog-Tax Is Safe (Not a Turn-25 Prison):** Even dedicated `Stall + Subjugate` (`AvgT=8.7`) and `SR3 + Zal` `Enshroud + Reconstitute + Stall + Subjugate + Lockdown` (`AvgT=7.7`) did **not** create degenerate stall locks. `ZL029 Subjugate` at `T+1`, `DUR 0`, `"from outside the field"` feels fair, disruptive on key turns, and non-oppressive.
2. **Why `0-Loyalty` Pure Zal Hits a Midgame `T+1` / `T+2` Hand-Size Ceiling:**
   - Because `0-Loyalty` Zal dumps `5–6` free `T-1`/`T` cards on Turn 1 and has **no faction-rule `+1 Draw` engine** (drawing only `1` natural card/turn from Turn 2 onward unless `Materialize` is active), topdecking a **`T+2` card (`ZL019 Zal Arena`, `ZL030 Manipulate`, `ZL017 Zal Monolith`)** on Turn 3+ requires holding **3 cards in hand simultaneously** (`4` cards in a `T=1` single-faction splash!). In `ZL-W6 #3`, `ZL019 Zal Arena` sat stranded in a `1–2` card hand from Turn 5 to Turn 11 simply waiting for 2 discard fodder cards.
   - **Implication for Future Zal Tuning:** `T-1` and `T` cards flow effortlessly, `T+1` is a real meaningful cost (`2` hand cards at `T=0`, `3` at `T=1`), and **`T+2` (`3` hand cards at `T=0`, `4` at `T=1`) is an apex cost** — totally justified on scary 3-turn rule-hijackers like `ZL030 Manipulate`, whereas build-around board pieces like `ZL019 Zal Arena` (`—/8` that already shuts off your own natural attacks!) or `ZL017 Zal Monolith` (`Unique`) are prime candidates to watch once we fix the remaining Zal bot nuances!
