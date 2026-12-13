# Overnight Meta Lab & Balance Recommendations Report (Dec 13, 2026)

> **Scope & Safety Status:** `src/data/raw/seedTabs.json` remains **100% untouched** (`0` live card stat/rule edits — verified via `git log` back to `f486922`). Every simulation below ran against the canonical, unmodified `seedTabs.json` dataset across **4 iterative Bot Lab coaching generations (`gen-030` → `gen-035` → `gen-042` → `gen-043`)**, **60 custom Wave 1–5 decks (`74` total canonical + theorycrafted decks now baked in `data/playtest-decks.csv`)**, **100% playable-card coverage (`270/270` cards exercised in live matches)**, and **`~7,500+` headless games** (`0 STUCK / 0 ENGINE_ERROR / 0 INVARIANT_VIOLATION`).
>
> **Companion Telemetry Reports:**
> - Designer-Refined Patch 1 Candidate Spec: `docs/balance/THEORYCRAFT_BALANCE_SKETCHES_DEC12.md`
> - Round 1 GH & SR Evolution (`Waves 1–3`, `gen-035`): `docs/balance/GH_SR_EVOLUTION_LAB_DEC13.md`
> - Round 2 & 3 Human-Play Autopsies, Anti-S Tech & 270-Card Multi-Faction Lab (`Waves 4–5`, `gen-042` & `gen-043`): `docs/balance/HUMAN_PLAY_AND_FACTION_AUTOPSY_DEC13.md`

---

## 1. State of the Game After Deep AI Coaching & Deck Exploration

Before suggesting any card changes, our core overnight goal was to separate **bot blind spots / unpolished decklists** from **true card-balance outliers**. Across Cycles 1–4 with Bot Lab (`gen-030` → `gen-043`, `18` targeted tactical/evaluation bug fixes across GH, SR, AR, RA, and Anti-Drone targeting), five major archetypes **solved themselves without changing a single card**:

| Question / Faction Concern | Pre-Overnight Baseline (`gen-030`) | Post-Coaching & Deck Lab (`gen-042` / `gen-043`) | Balance Verdict |
| :--- | :---: | :---: | :--- |
| **Can Gene Hunters play like humans (`2–3` free bodies + Turn-1 Husks + `Amorphous Mass` + `Ultimate Lifeform`)?** | `16.1%–18.8%` (`Full GH`); Wave 1 needed `12–14` `0`-cost bodies (`38.3%`) | **`45.0%` Core-15 / `25.0%` Top-8** in **Pure `GH L4` with ONLY `2` zero-cost cards** (`#62`, `2-2` vs `Even Kingdom`!); **`50.8%` Core-15** in **`3`-starter `GH3/SR1`** (`#66`) | **Human GH works!** Keep `GHR01` lore-pure (`no [L2]/[L4]` rules). Optional surgical QoL nudge on `GH019 Queen Beever` only if you want Pure `GH L4` closer to `50%`. |
| **Can Spell-Themed Sorcerers & `Enshroud + Reconstitute` late-game scale thrive?** | `14.3%` (`Hand Destruction Sorcs`); `22.5%` (`Enshroud` pre-Cycle-4) | **`71.7%`** (`15-Spell SR L4` `#55`), **`45.8%`** (`20-Spell SR L4` `#54`), **`45.8%` @ `11.4T`** (`Enshroud + Reconstitute` `#63`, **`3-1` vs `Even Kingdom`**), **`50.8%`** (`Reforger/Reset/Golem` `#64`), **`73.3%`** (`SR2/KG2` `#59`) | **Sorcerers offensive/recursion spells are healthy!** Only the agreed defensive-spell reworks (`SR015 Lockdown`, `SR013 Numb`) are needed (`SR004 Regenerate` is already clean in `seedTabs.json`). |
| **Can Digital Long-Game / Arena Ramp Decks thrive (`Turn 8–13`) without Turn-25+ stall?** | `37.5%–40.2%` (`Arena Ramp`, bot hoarded `12 Boos` & skipped `Dino`) | **`76.7%` Core-15** (`AR2/CN2 Beverage Distributor` `#71`, `8-0` vs `Even Kingdom`), **`58.3%` Core-15 @ `AvgT=12.7T`** (`AR3/RA1 Tired Tribal` `#70`, `46.9%` Top-8), **`Dino` cast bug fixed** | **Digital midrange/ramp window (`8–13` turns) works cleanly!** Previously `0`-deck `AR022 Beverage Distributor` is a star engine. |
| **Are Reanimators weak across the board, or just specific builds?** | `14.3%–35.7%` (`Magic Tricks` & `Full Reanimators`) | **`68.3%` Core-15 / `57.8%` Top-8** (`RA2/MC2 Embalmed King + Living Zapper` `#72`); Pure `RA L4` remains `30.4%` | **`RAR01 [L2]` + `Embalmed King` is S/A-tier in hybrids!** Pure `RA L3–L4` lags because native Reanimate payoffs are `1 HP` and `Wandering Spirit` helps opponents. |
| **Were unplayed Chronites cards (`Prism`, `Extend/Contract`, `Expand`) weak?** | `0` decks in CSV (`CN019 Accelerate` exposed multi-0-DUR engine loop) | **`58.3%` Core-15** (`CN L4 Unturned Clean` `#65`, `3-1` vs `Even Kingdom`); **`90.0%` Core-15** (`CN3/SR1 Contract + Prism` `#73`, `AvgT=5.5`) | **Very strong once the `CONTINUE_ZERO_DUR` engine re-scan bug is avoided!** `CN3/SR1` (`90.0%`) is a top meta-watch deck post-Machine nerfs. |

---

## 2. Empirical Answer to Your Anti-Meta Tech Question

We tested both anti-meta deckbuilding hypotheses directly on `gen-043` (`TECH-W5 #10` Midrange `AR2/KG2` w/ `4x Maneater + 3x Sapper + 4x Crossbowman`, and `TECH-W5 #11` / `#74` Dedicated Anti-Engine `SR2/KG2` w/ `4x Deconstructor + 4x Mage + 3x Sapper + 4x Crossbowman + 3x Siphon`):

| Tech Deck | Core-15 Overall WR | Top-8 S/A Gauntlet WR | vs `Even Kingdom` + `Andrea's Even KG` (`8g`) | vs `Drone Spam` + `Full Machines` (`8g`) |
| :--- | :---: | :---: | :---: | :---: |
| **`#74` Anti-S `SR2/KG2`** (`4x Deconstructor, 4x Mage, 3x Sapper, 3x Siphon`) | **`70.0%`** (`42-18-0`) | **`46.9%`** (`15-17-0`) | **`8-0` (`100%`)** | **`0-8` (`0%`)** |
| **`TECH-W5 #10` Midrange `AR2/KG2`** (`4x Maneater, 3x Sapper, 4x Crossbowman`) | **`55.0%`** (`33-27-0`) | **`34.4%`** (`11-21-0`) | **`3-5` (`37.5%`)** | **`0-8` (`0%`)** |
| **`#71` `AR2/CN2` Beverage/Flatten** (`3x Flatten, 4x Looper, 3x Grappler`) | **`76.7%`** (`46-14-0`) | **`53.1%`** (`17-15-0`) | **`8-0` (`100%`)** | **`1-7` (`12.5%`)** |
| **`#73` `CN3/SR1` Contract/Prism** (`4x Extend/Contract, 4x Deconstructor`) | **`90.0%`** (`54-6-0`) | **`81.3%`** (`25-5-2`) | **`8-0` (`100%`)** | **`3-5` (`37.5%`, `2-2` vs Full MC)** |

### Key Takeaway
- **Against `Even Kingdom`:** Counter-deckbuilding works **exceptionally well** — multiple A/S builds (`#74`, `#71`, `#73`, `#59`, and `#63` `Enshroud + Reconstitute` at `5-3`) beat `Even Kingdom` decisively while maintaining `55%–90%` overall peer win rates.
- **Against `Machines` (`Drone Spam` & `Full Machines`):** Even **15+ dedicated anti-token & anti-building hate cards** (`4x Maneater` / `4x Mage` / `4x Deconstructor` / `3x Sapper`) + Cycle 2's anti-Drone/Collector targeting coach still went **`0-8`** in midrange shells because `MC002 Jumpstart`, `MC001 Collector`, `MC003 Recycler`, `MC004 Drone Cannon`, `MC013 Defender`, and `MC020 Emergency Protocol` out-pace `1-for-1` and `3-for-1` removal on Turns 1–3. **This confirms `Machines` genuinely needs card-level balance trims.**

---

## 3. Critical Engine Bug Found (`P0` Handed Off to Track 2): `0-DUR` Chronites Multi-Flip Re-Scan Loop

- **Actual `CNR01` Text in `src/data/raw/seedTabs.json`:**
  - `Whenever one of your Chronites cards would be destroyed due to having 0 DUR, it is instead Aged or Reverted (such that it flips over to its reverse side)`
  - `[L2] D (Auto): Draw 1 more card, then attempt to destroy all 0 DUR cards now instead of at your End phase`
  - `[L4] Your 0 DUR cards are no longer destroyed due to having 0 DUR during other players’ turns`
- **Exact Engine Root Cause (`src/engine/phases.ts` + `src/engine/stack.ts`):**
  - `CN019 Accelerate` (`L1` Past Spell, `Cost 0`, `SPD 1`, `DUR 0`) and its linked reverse face `CN020 Decelerate` (`L1` Future Spell, `Cost 0`, `SPD 3`, `DUR 0`) both have printed `DUR = 0`.
  - When `CN019 Accelerate` is on the field alongside **at least one other `0-DUR` Chronites card** (`chroniteFlips.length >= 2`) during a `0-DUR` destruction check, `resolveZeroDurForPlayer` (`src/engine/phases.ts:405–447`) opens `"0-DUR Chronites Flip Order"` and queues `CONTINUE_ZERO_DUR`.
  - After `Accelerate (DUR 0)` flips once to `Decelerate (DUR 0)`, `CONTINUE_ZERO_DUR` (`src/engine/stack.ts:720–724`) calls `resolveZeroDurForPlayer` **from scratch** without tracking which cards already flipped during that `0-DUR` check — seeing `Decelerate (DUR 0)` + the second `0-DUR` card (`>= 2` again!) and flipping `Decelerate ↔ Accelerate` endlessly on the same turn until `ACTION_CAP`!
  - **Status:** Reported directly to **Track 2 (`Remnants [2]`)** so `resolveZeroDurForPlayer` / `CONTINUE_ZERO_DUR` processes each card at most once per `0-DUR` destruction check (matching your design intent) and checks whether `CNR01` text needs any extra clarity.

---

## 4. Tier 1 Balance Patch Proposal (Verbatim `seedTabs.json` Specs & Agreed Patch 1 Changes)

All current specs below are copied **verbatim** from `src/data/raw/seedTabs.json`, paired with the agreed Patch 1 spec from `docs/balance/THEORYCRAFT_BALANCE_SKETCHES_DEC12.md`:

| Card ID & Name | Verbatim Current Spec (`src/data/raw/seedTabs.json`) | Agreed Patch 1 Spec | Evidence & Design Goal | Engine Hook Update (Track 2)? |
| :--- | :--- | :--- | :--- | :---: |
| **`MC004` Drone Cannon** | `L2` Front Minion, `Cost 1M 2P`, `0/4`<br>`S (Auto): Destroy 1 Drone to deal 2 damage to a target. Initialize` | **`HP 4 → 3` (`0/4 → 0/3`)**<br>*(keep `1M 2P` & `Initialize`)* | Puts `Drone Cannon` cleanly into `Fireball` (`3 DMG`), `Implode` (`<=3 HP`), `Zapper` (`3 DMG`), and `3-ATK` combat range without breaking Machines' tempo engine. | Data only (`seedTabs.json`) |
| **`MC013` Defender** | `L2` Front Minion, `Cost 1M 2P`, `0/4`<br>`(Auto): Store 4`<br>`S (Auto): Set HP to 4. Initialize`<br>`(Auto): When another ally is attacked, [(Use): Discharge 2 to make this card join the battle instead. Repeatable]` | **`Store 4 → Store 3`** and **`S (Auto): Heal 1 HP`** *(replacing `S (Auto): Set HP to 4. Initialize`)* | Keeps `1M 2P`, `0/4` stats, and `Discharge 2` intercept intact while allowing multi-turn combat/spell chip damage to stick across turns. | **Yes** (`src/engine/cards/machines.ts` + `seedTabs.json`) |
| **`MC002` Jumpstart** | `L3` Back Spell, `Cost 0`, `SPD 1`, `DUR 0`<br>`(Play): Create 2 Power and 1 Material, then play as a Drone 1 card from your discard`<br>`(Auto): This card’s controller takes 2 damage when this card leaves the field` | **`Cost 0 → Cost 1P`** | Still playable on Turn 1 after `S (Use): +1M +4P` (netting `+1P, +1M, +1 Drone`), preventing `0-Power` tap-out chain extensions without killing Machines' opening curve. | Data only (`seedTabs.json`) |
| **`MC006` Firewall** | `L2` Back Spell, `Cost 8P`, `SPD 1`, `DUR 2`<br>`(Auto): While this card is active, give minions and buildings on your field with either 0 ATK or no ATK stat the following effect: “(Auto): When this card is attacked, deal 2 damage to its attacker before it joins the battle”` | **Hold off (no change for now)** *(if ever nerfed to `1` damage later, lower Cost below `8P`)* | Trimming `Drone Cannon`, `Defender`, and `Jumpstart` first avoids killing the fun `Zero-Attack Fortress` build-around. | None |
| **`KG001` Firestorm** | `L4` Back Spell, `Cost LV9`, `SPD 2`, `DUR 0`<br>`(Hand): You may Pay 2 to then play this card, but you must target yourself for the final DMG effect and then destroy this card if you do so`<br>`E (Exh): Target up to 3 cards to deal 3, 2, then 1 damage to, then you may target a different card of type spell and destroy it. Deal 1 DMG to a target for each card destroyed by this card this turn` | **`(Hand): Pay 2 → Pay 1`** *(keep self-target + self-destroy on early `(Hand)` play)*;<br>**`E (Exh)` final clause:** `"Deal 1 DMG to a card for each card destroyed by this card this turn"` *(cannot hit opponent player)* | Requires `LV8` raw (`LV7` with `KG018 Wizard`) for emergency `(Hand)` mode and keeps `E (Exh)` bonus splash strictly on cards, curbing unavoidable End-phase face-burn wins. | **Yes** (`src/engine/cards/kingdom.ts` + `seedTabs.json`) |
| **`SR015` Lockdown** | `L2` Back Spell, `Cost 1MP`, `SPD 1`<br>`G/R (Exh): Drain 1 to mark a slot until the start of your next turn. If you targeted that slot last turn, Drain 3 more instead to activate this effect`<br>`(Auto): Cards can’t be played into, attack from, or leave the field from the marked slot via card or faction rule effects` | **`L2 → L3`, `Cost 1MP`, `SPD 2`**<br>`(Hand): Obliterate this card to immediately cancel and prevent the effects of a minion or building until your next Start phase. Repliable`<br>`G/R (Exh): Drain 2 to prevent a minion or building from triggering or activating any of its effects and prevent it from unexhausting until your next Start phase. Can’t target the same card twice in a row` | Replaces slot-index memory (`13%` P-WR in `SR-W4 #10`) with an interactive `SPD 2` answer to snowbally minion/building engines + Oblivion fuel for `Reconstitute`. | **Yes** (`src/engine/cards/sorcerers.ts` + `seedTabs.json`) |
| **`SR013` Numb** | `L1` Back Spell, `Cost 1MP`, `SPD 2`<br>`(Hand): Obliterate this card to exhaust a card and prevent it from unexhausting until your next Start phase. Repliable`<br>`(Auto): When a marked card would unexhaust, you may [(Use): Drain 3 to prevent it from unexhausting, then reset all this card’s marks]`<br>`G/R (Exh): Mark and exhaust a card` | Keep `(Hand)` (`L1, 1MP, SPD 2`); replace bottom two lines with:<br>**`(Exh): Drain 1 to exhaust up to 3 minions with 1 or less HP. Repliable`** | Plain `(Exh)` + `Repliable` at `SPD 2` lets Spell-Sorcerers answer up to 3 `<=1 HP` swarm attackers (`Drones`, `1-HP` aggro units) in any phase (`10%` P-WR pre-rework in `SR-W4 #10`). | **Yes** (`src/engine/cards/sorcerers.ts` + `seedTabs.json`) |
| **`SR004` Regenerate** | `L1` Back Spell, `Cost 1MP`, `SPD 1`<br>`(Hand): Obliterate this card to put the bottom card of your discard into your hand, and then raise the HP of this card’s controller by 2. Repliable`<br>`G/R (Exh): Drain up to 3 to heal a target X+1 missing HP (where X equals the number of cards drained by this effect)` | **Already clean in repo!** *(No `S` phase lockout exists on `(Hand)` in `seedTabs.json` or `sorcerers.ts`; only external card sheet/PNG needs updating if it still says `S (Hand)`.)* | Confirmed clean in digital rules engine & seed data. | None |

---

## 5. Tier 2 Watchlist & Optional Candidates Uncovered Overnight (Verbatim Specs)

### A. Machines Non-Cannon Hybrid Watch (`MC001 Collector`, `MC017 Zapper` & `MC020 Emergency Protocol`)
- **Overnight Finding:** Two brand-new `L2/L2` hybrids running **`0` copies of `MC004 Drone Cannon`, `MC013 Defender`, `MC002 Jumpstart`, or `MC006 Firewall`** posted S/A+-tier win rates:
  - **`#69` `Hybrid SR2/MC2` (`Collector + Recycler + Battery + Zapper + Striker + Conjure`)**: **`85.0%` Core-15 WR (`75.0%` Top-8)**!
  - **`#72` `Hybrid RA2/MC2` (`Collector + Living Zapper + Embalmed King`)**: **`68.3%` Core-15 WR (`57.8%` Top-8)**!
- **Verbatim Cards Driving Those Shells:**
  - **`MC001` Collector (`L2` Back Building, `1M 3P`, `—/2`):** `(Auto): Store 3` / `D (Auto): Create 3 Power. Draw 1 card. Initialize`
  - **`MC017` Zapper (`L2` Front Minion, `2M 4P`, `0/5`):** `(Auto): Store 5` / `(Auto): Set this minion’s ATK to X (equal to Stored Power in this card)` / `G/R (Exh): Discharge 2 to deal 3 damage to a non-player target. Repliable`
  - **`MC020` Emergency Protocol (`L4` Back Spell, `6P`, `SPD 3`, `DUR 0`):** `(Re, Play): Play and exhaust 2 Drones from the top of your deck, then play and exhaust every card in your hand as a Drone. All Drones played by this card can’t unexhaust until the start of your next End phase`
- **Watch Recommendation:** Apply Tier 1 (`MC004`, `MC013`, `MC002`) first. If `Full Machines` / `Drone Spam` (`MC020` Turn-2 full-hand Drone dump) or `SR2/MC2` (`MC001` + `MC017`) remain `>70–75%` post-Patch-1, consider capping `MC020 Emergency Protocol`'s hand-to-Drone dump (or `6P → 8P`) or trimming `MC017 Zapper` (`Store 5 / 0/5` → `Store 4 / 0/4` or `G/R (Exh): Discharge 3`).

### B. Chronites Anti-Building Storm Watch (`#73` `CN3/SR1` Hit `90.0%` Core-15!)
- **What we found:** Pairing previously `0`-deck **`CN003 Extend` / `CN004 Contract`** (`Future L1`, `1CN`, `SPD 1`, `DUR 3`: `(Play): Reduce another card's DUR by 2` / `(Auto): Whenever a card you control Ages, Revert this card`) + **`CN031 Chronite Prism`** (`Past L1`, `1CN`, `—/3`, `DUR 3`: `E (Auto): Deal 1 damage to X targets (where X=1 for every 3 cards played this turn)`) + **`CN057 Respawner`** (`Past L1`, `Cost 0`, `—/2`, `DUR 3`: `G (Auto): Discard a card, then Herald a card in your discard with an average cost of 1 or less onto your field and exhaust it`) + **`SR018 Deconstructor`** posted **`90.0%` (`54-6-0`)** on Core-15 (`8-0` vs `Even Kingdom`, `2-2` vs `Full Machines`).
- **Recommendation:** Watch `#73` closely right after Patch 1 lands — `CN057 Respawner` (`Cost 0`) + `CN004 Contract` (auto-Reverting on ally Age) is the #1 candidate to surge once Machines is trimmed.

### C. Optional Pure Gene Hunters `L4` QoL (Zero Changes to `GHR01` Lore!)
- `2`-starter Pure `GH L4` (`#62`) is already up to **`45.0%` Core-15 / `25.0%` Top-8 (`2-2` vs `Even Kingdom`)**. If you ever want a light card-only nudge for Pure `GH L4`:
  - **`GH019` Queen Beever (`L3` Front Minion, `A2`, `1/3`):** `Region: Front → Any` (or `1/3 → 1/4`) so `3-DMG` `Wizard`/`Zapper` snipes don't immediately remove GH's primary Husk generator on Front, or **`GH015` Roaming Researcher (`L4`, `A2`, `—/2`, `DUR 3`)** `HP 2 → 3` (from `THEORYCRAFT_BALANCE_SKETCHES_DEC12.md`).
  - **`GH008` Persistent Plague (`L2` Any HySpell, `A1`, `—/3`, `DUR 1`):** Currently only jumps to an opponent's Front on destruction *"If there is no card available in your Front"* — which rarely triggers when GH has Husks/hosts on Front (`25.8%` in `GH-W4 #6`).

### D. Optional Pure Reanimators `L3–L4` Polish (`30.4%` Pure `RA L4` vs `68.3%` `RA2/MC2`)
- **`RA022` Wandering Spirit (`L4` Front Minion, `B1`, `0/5`):** `R (Auto): Draw 1, then let your opponent Return a card to their hand` mandatory-triggers every Regroup (`12.5%` WR in `RA-W5 #4`), giving midrange opponents free discard-to-hand recursion before `E (Use)` can donate it. Making the opponent Return go to the top/bottom of their deck (or making `R` optional `R (Use)`) stops it from backfiring before `E`.
- **`RA020` Lonely Visage (`L0` Front Unique Minion, `B1`, `1/4`, textless):** Giving this unused Unique minion `Living` or `1-HP` ally non-battle damage protection could give Pure `RA` (`3/1 Rune-Carved Cadaver`, `Ancient Archer`, `Cursed Ritualist`) resilience against `1-DMG` sweepers without buffing `RA2/MC2` `Zapper` builds.

### E. Unplayed Zal `T+2` Utility Spells (`ZL029 Subjugate` & `ZL030 Manipulate`)
- **`ZL029` Subjugate (`Any` Spell, `T+2`, `DUR 0`)** and **`ZL030` Manipulate (`Any` Spell, `T+2`, `DUR 3`)** cost `3` full hand cards even at `T=0` (`4–5` hand cards in hybrid Zal decks) for `0` board stats (`0-32` in `ZL-W5 #9`). Lowering `T+2 → T+1` would make them viable anti-combo / anti-L4 tech options.

---

## 6. Bundled Playtest Roster Expansion (`61` → `74` Verified 40-Card CSV Decks)

Added **13 verified 40-card Wave 4 & Wave 5 archetypes (`#62–#74`)** to `data/playtest-decks.csv` → `src/data/raw/playtestDecks.json` (`#62–#65` `Pure L4`, `#66–#74` `Hybrid L2+`), all `100%` scripted and passing `npm.cmd run check`.
