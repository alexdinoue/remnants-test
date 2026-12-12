# Overnight Meta Lab & Balance Recommendations Report (Dec 13, 2026)

> **Scope & Safety Status:** `src/data/raw/seedTabs.json` remains **100% untouched** (`0` live card stat/rule edits). All findings below come from **4 iterative Bot Lab coaching generations (`gen-030` → `gen-035` → `gen-042` → `gen-043`)**, **60 custom Wave 1–5 decks (`74` total canonical + theorycrafted decks now baked in `data/playtest-decks.csv`)**, **100% playable-card coverage (`270/270` cards exercised in live matches)**, and **`~7,500+` headless games** (`0 STUCK / 0 ENGINE_ERROR / 0 INVARIANT_VIOLATION`).
>
> **Companion Telemetry Reports:**
> - Round 1 GH & SR Evolution (`Waves 1–3`, `gen-035`): `docs/balance/GH_SR_EVOLUTION_LAB_DEC13.md`
> - Round 2 & 3 Human-Play Autopsies, Anti-S Tech & 270-Card Multi-Faction Lab (`Waves 4–5`, `gen-042` & `gen-043`): `docs/balance/HUMAN_PLAY_AND_FACTION_AUTOPSY_DEC13.md`

---

## 1. State of the Game After Deep AI Coaching & Deck Exploration

Before suggesting any card changes, our core overnight goal was to separate **bot blind spots / unpolished decklists** from **true card-balance outliers**. Across Cycles 1–4 with Bot Lab (`gen-030` → `gen-043`, `+100+` effective Elo and `18` targeted tactical/evaluation bug fixes across GH, SR, AR, RA, and Anti-Drone targeting), five major archetypes **solved themselves without changing a single card**:

| Question / Faction Concern | Pre-Overnight Baseline (`gen-030`) | Post-Coaching & Deck Lab (`gen-042` / `gen-043`) | Balance Verdict |
| :--- | :---: | :---: | :--- |
| **Can Gene Hunters play like humans (`2–3` free bodies + Turn-1 Husks + `Amorphous Mass` + `Ultimate Lifeform`)?** | `16.1%–18.8%` (`Full GH`); Wave 1 needed `12–14` `0`-cost bodies (`38.3%`) | **`45.0%` Core-15 / `25.0%` Top-8** in **Pure `GH L4` with ONLY `2` zero-cost cards** (`#62`, `2-2` vs `Even Kingdom`!); **`50.8%` Core-15** in **`3`-starter `GH3/SR1`** (`#66`) | **Human GH works!** Keep `GHR01` lore-pure (`no [L2]/[L4]` rules). Optional surgical QoL nudge on `GH019 Queen Beever` only if you want Pure `GH L4` closer to `50%`. |
| **Can Spell-Themed Sorcerers & `Enshroud + Reconstitute` late-game scale thrive?** | `14.3%` (`Hand Destruction Sorcs`); `22.5%` (`Enshroud` pre-Cycle-4) | **`71.7%`** (`15-Spell SR L4` `#55`), **`45.8%`** (`20-Spell SR L4` `#54`), **`45.8%` @ `11.4T`** (`Enshroud + Reconstitute` `#63`, **`3-1` vs `Even Kingdom`**), **`50.8%`** (`Reforger/Reset/Golem` `#64`), **`73.3%`** (`SR2/KG2` `#59`) | **Sorcerers offensive/recursion spells are healthy!** Only the agreed defensive-spell reworks (`SR015 Lockdown`, `SR013 Numb`, `SR004 Regenerate` typo) are needed. |
| **Can Digital Long-Game / Arena Ramp Decks thrive (`Turn 8–13`) without Turn-25+ stall?** | `37.5%–40.2%` (`Arena Ramp`, bot hoarded `12 Boos` & skipped `Dino`) | **`76.7%` Core-15** (`AR2/CN2 Beverage Distributor` `#71`, `8-0` vs `Even Kingdom`), **`58.3%` Core-15 @ `AvgT=12.7T`** (`AR3/RA1 Tired Tribal` `#70`, `46.9%` Top-8), **`Dino` cast bug fixed** | **Digital midrange/ramp window (`8–13` turns) works cleanly!** Previously `0`-deck `AR022 Beverage Distributor` is a star engine. |
| **Are Reanimators weak across the board, or just specific builds?** | `14.3%–35.7%` (`Magic Tricks` & `Full Reanimators`) | **`68.3%` Core-15 / `57.8%` Top-8** (`RA2/MC2 Embalmed King + Living Zapper` `#72`); Pure `RA L4` remains `30.4%` | **`RAR01 [L2]` + `Embalmed King` is S/A-tier in hybrids!** Pure `RA L3–L4` lags because native Reanimate payoffs are `1 HP` and `Wandering Spirit` helps opponents. |
| **Were unplayed Chronites cards (`Prism`, `Extend/Contract`, `Expand`) weak?** | `0` decks in CSV (`CN019 Accelerate` caused `[L4]` infinite loop) | **`58.3%` Core-15** (`CN L4 Unturned Clean` `#65`, `3-1` vs `Even Kingdom`); **`90.0%` Core-15** (`CN3/SR1 Contract + Prism` `#73`, `AvgT=5.5`) | **Very strong once `CN019` loop is avoided!** `CN3/SR1` (`90.0%`) is actually a top meta-watch deck post-Machine nerfs. |

---

## 2. Empirical Answer to Your Anti-Meta Tech Question

Earlier you asked two great design questions:
1. *Can A/B midrange decks swap in anti-meta tech cards (`Maneater`, `Sapper`, `Deconstructor`, `Mage`) to beat S-tier outliers without dropping too much against peers?*
2. *Can a dedicated anti-S breaker deck post a positive overall win rate?*

We tested both directly on `gen-043` (`TECH-W5 #10` Midrange `AR2/KG2` w/ `4x Maneater + 3x Sapper + 4x Crossbowman`, and `TECH-W5 #11` / `#74` Dedicated Anti-Engine `SR2/KG2` w/ `4x Deconstructor + 4x Mage + 3x Sapper + 4x Crossbowman + 3x Siphon`):

| Tech Deck | Core-15 Overall WR | Top-8 S/A Gauntlet WR | vs `Even Kingdom` + `Andrea's Even KG` (`8g`) | vs `Drone Spam` + `Full Machines` (`8g`) |
| :--- | :---: | :---: | :---: | :---: |
| **`#74` Anti-S `SR2/KG2`** (`4x Deconstructor, 4x Mage, 3x Sapper, 3x Siphon`) | **`70.0%`** (`42-18-0`) | **`46.9%`** (`15-17-0`) | **`8-0` (`100%`)** | **`0-8` (`0%`)** |
| **`TECH-W5 #10` Midrange `AR2/KG2`** (`4x Maneater, 3x Sapper, 4x Crossbowman`) | **`55.0%`** (`33-27-0`) | **`34.4%`** (`11-21-0`) | **`3-5` (`37.5%`)** | **`0-8` (`0%`)** |
| **`#71` `AR2/CN2` Beverage/Flatten** (`3x Flatten, 4x Looper, 3x Grappler`) | **`76.7%`** (`46-14-0`) | **`53.1%`** (`17-15-0`) | **`8-0` (`100%`)** | **`1-7` (`12.5%`)** |
| **`#73` `CN3/SR1` Contract/Prism** (`4x Contract -2 DUR, 4x Deconstructor`) | **`90.0%`** (`54-6-0`) | **`81.3%`** (`25-5-2`) | **`8-0` (`100%`)** | **`3-5` (`37.5%`, `2-2` vs Full MC)** |

### Key Takeaway
- **Against `Even Kingdom`:** Counter-deckbuilding works **exceptionally well** — multiple A/S builds (`#74`, `#71`, `#73`, `#59`, and even `#63` `Enshroud + Reconstitute` at `5-3`) beat `Even Kingdom` decisively while maintaining `55%–90%` overall peer win rates. Trimming `KG001 Firestorm`'s direct face damage is still healthy polish, not an emergency teardown.
- **Against `Machines` (`Drone Spam` & `Full Machines`):** Even **15+ dedicated anti-token & anti-building hate cards** (`4x Maneater` / `4x Mage` / `4x Deconstructor` / `3x Sapper`) + Cycle 2's anti-Drone/Collector targeting coach still went **`0-8`** in midrange shells. Why? Because on Turns 1–2, `MC001 Collector` (`0/3` refunding `+1M` + `+4P/turn`) + `MC003 Recycler` + `MC004 Defender` (`0/3` Front armor/thorns) + `MC020 Emergency Protocol` (`6P` dumping `8–10` Drones onto the board on Turn 2 for Turn-3 lethal) out-paces `1-for-1` and `3-for-1` removal before Turn 3 arrives. **This confirms `Machines` genuinely needs card-level balance trims.**

---

## 3. Critical Rules / Card-Data Bugs Found (`P0` Fixes Before / Alongside Patch 1)

### `P0-A` — `CN019 Accelerate` (`DUR 0`) ↔ `CN020 Decelerate` (`DUR 0`) Mandatory Infinite Loop at Chronites `[L4]`
- **What happens right now:**
  1. `CN019 Accelerate` is a Past Spell with printed **`DUR = 0`** and text: `S (Auto): Increase the SPD of a card by 1.`
  2. Its Future back-face `CN020 Decelerate` ALSO has printed **`DUR = 0`** (`(Play): Prevent a card from having its SPD increased...`).
  3. Under **Chronites `[L4]`** (`CNR01`: *"[L4] Your Future Chronites cards with 0 DUR Revert instead of being destroyed"*), the moment `CN019` or `CN020` reaches Draw phase Step 7 (`0-DUR` check), `Accelerate (DUR 0)` Ages into `Decelerate (DUR 0)`, which immediately Reverts into `Accelerate (DUR 0)`, looping infinitely (`2,600` actions → `ACTION_CAP` forced draw)!
  4. In addition, because `CN019 Accelerate` enters Past at `DUR 0` and has no `(Play)` effect, at `L1–L3` it Ages at the very next Draw phase *before* Start phase (`S`), meaning its printed **`S (Auto)` effect can never naturally trigger** unless another card adds `DUR` to it first!
- **Recommended Fix (Both `src/data/raw/seedTabs.json` + Track 2 Engine Guard):**
  1. **Card Data (`CN019` / `CN020`):** Change `CN019 Accelerate` printed `DUR` from **`0` → `1`** (so it survives `1` Draw tick, fires `S (Auto)` once, and then Ages cleanly at the next Draw phase; or give `CN020 Decelerate` `DUR 1` as well if you want its SPD-lock aura/spell to persist 1 turn).
  2. **Rules / Engine Safety (`CNR01 [L4]`):** Clarify that during a single Draw phase `0-DUR` check, each card can Age or Revert **at most once** (preventing any `0-DUR ↔ 0-DUR` card pair from ever infinite-looping in one Draw step).

### `P0-B` — `SR004 Regenerate` `(Hand)` Start-Phase Lockout Typo
- Confirmed in Wave 4 (`SR-W4 #10`, `10%` play-rate / `0%` P-WR): `SR004` currently reads `S (Hand): Obliterate this card to heal a minion to full HP. Repliable`, locking an emergency combat/burn save spell strictly to the Start phase (`S`). Removing the `S` prefix (`(Hand): Obliterate this card...`) matches intended paper play.

---

## 4. Tier 1 Balance Patch Proposal (Agreed & Empirically Validated)

These 5 card updates align with our earlier design discussion and are now backed by full post-coaching Wave 4 & Wave 5 baselines:

| Card ID & Name | Current Printed Spec | Proposed Patch 1 Spec | Evidence & Design Goal | Engine Hook Update (Track 2)? |
| :--- | :--- | :--- | :--- | :---: |
| **`MC004` Defender** | `L1` Front Minion, `1M 2P`, `0/3`, `SPD 2` (`+1` battle armor to adjacent Machine minions; `1` thorns DMG when Machine minion attacked) | **`0/3` → `0/2` HP** | `0/3` dodges `2-DMG` `Crossbowman`/`Fireball`/`Blaster` snipes on Turn 1 while giving every Drone effective `2 HP` in combat. At `0/2`, ranged `2-DMG` interaction cleanly answers it. | Data only (`seedTabs.json`) |
| **`MC002` Drone Cannon** | `L2` Back Building, `0` cost (`0M 0P`), `0/2`, `SPD 2`, `(Exh): Destroy up to 2 Drones to deal 1 DMG per Drone...` | **Cost `0` → `1P`** | Stops free `0`-resource multi-Cannon Turn-1/2 dumps alongside `Collector` while keeping the card cheap and responsive once any Power generator is online. | Data only (`seedTabs.json`) |
| **`KG001` Firestorm** | `L4` Back Spell, `LV6`, `SPD 1`, `DUR 2`; `(Hand): Pay 2 and discard this card to deal 1 DMG to all cards and players. Repliable`; `S (Auto): Deal 2 DMG to all cards and opponent` | **Remove direct opponent-player damage on both modes; keep self-damage on `(Hand)` mode; lower `(Hand)` `Pay 2` → `Pay 1`** | Preserves `Firestorm` as Even Kingdom's premier anti-swarm board sweeper (`Pay 1` makes early defensive clears smoother without `Wizard` dependency) while removing unavoidable face-burn inevitability. | **Yes** (`src/engine/cards/kingdom.ts` + `seedTabs.json`) |
| **`SR015` Lockdown** | `L4` Back Spell, `2MP`, `SPD 1`, `DUR 3`; `G/R (Use): Drain 2 -> prevent target minion/building from using effects or unexhausting...` (`13%` P-WR in `SR-W4 #10`) | **`L3`, Cost `1MP`, `SPD 2`, `DUR 3`**<br>`(Hand): Obliterate this card to immediately cancel and prevent the effects of a minion or building until your next Start phase. Repliable`<br>`G/R (Exh): Drain 2 to prevent a minion or building from triggering or activating any of its effects and prevent it from unexhausting until your next Start phase. Can't target the same card twice in a row` | Gives spell-based Sorcerers (`L3+`) an affordable, `SPD 2` interactive answer to snowbally `Collector` / `Queen Beever` / `Beverage Distributor` / `Drone Cannon` engines, plus Oblivion fuel for `Reconstitute`! | **Yes** (`src/engine/cards/sorcerers.ts` + `seedTabs.json`) |
| **`SR013` Numb** | `L2` Back Spell, `0MP`, `SPD 2`, `DUR 2`; `(Hand)` `-2 ATK` Repliable; `C (Exh): Drain 1 -> -3 ATK` (`10%` P-WR in `SR-W4 #10`) | Keep `(Hand)` effect; rework bottom ability to:<br>**`(Exh): Drain 1 to Exhaust up to 3 minions with 1 or less HP. Repliable`** | Directly fills Sorcerers' missing anti-wide-token slot (`Drones`, `1-HP` aggro Combatants/Archers/Cadavers) at `SPD 2` during Combat or pre-combat. | **Yes** (`src/engine/cards/sorcerers.ts` + `seedTabs.json`) |

*(Per your call, **`MC013 Firewall`** stays **untouched** in Patch 1 so we don't kill the fun `Zero-Attack Fortress` strategy!)*

---

## 5. Tier 2 New Balance Candidates Uncovered Overnight (For Your Consideration)

After exercising all `270` cards and discovering new `85%–90%` hybrids in Waves 4 & 5, here are the highest-value **optional / follow-up candidates** to consider either for Patch 1 or Patch 2:

### A. Machines Core Economy Watch (`MC001 Collector` & `MC020 Emergency Protocol`)
- **Why this popped up overnight:** Two brand-new hybrids with **`0` copies of `Drone Cannon`, `Defender`, `Firewall`, or `Destruction Protocol`** posted S+-tier win rates on `gen-042`/`gen-043`:
  - **`#69` `Hybrid SR2/MC2` (`Collector + Recycler + Battery + Zapper + Striker + Conjure`)**: **`85.0%` Core-15 WR (`75.0%` Top-8)**!
  - **`#72` `Hybrid RA2/MC2` (`Collector + Living Zapper + Embalmed King`)**: **`68.3%` Core-15 WR (`57.8%` Top-8)**!
- **Root Cause:**
  1. **`MC001 Collector` (`L2`, `1M 1P`, `0/3`, `(Play): Create 1 Material` + `S/R: +2P` = `+4P/turn`)** effectively costs **`0 net Material` and `1P`** for a **`0/3` body** that generates `4 Power` every turn. Whenever a second faction solves Machines' L2 card draw (`Conjure` or `RAR01 [L2] Living`), `Collector` + `MC017 Zapper` (`2M 4P` for a `5/5` that shoots `3 DMG` Repliable) snowballs almost as hard as `Drone Spam`.
  2. In `Full Machines` / `Drone Spam`, **`MC020 Emergency Protocol` (`L4`, `6P`, `DUR 0`, `(Play): Create 1 Drone per Material, up to empty slots`)** routinely dumps **`8–10` unexhausted/ready-next-turn Drones on Turn 2** off two `Collectors`, forcing Turn-3 lethal even through `Mage`/`Maneater`.
- **Gentle Lever Options (if Patch 1 `Defender` + `Drone Cannon` isn't enough):**
  - **`MC001 Collector`:** `0/3` → **`0/2` HP** (matches `Defender`, letting `Crossbowman`/`Fireball` interact with Turn-1 `Collector`!) OR cost `1M 1P` → **`1M 2P`**.
  - **`MC020 Emergency Protocol`:** Cap Drone creation at **`up to 6 Drones`** (or cost `6P` → **`8P`**) to shave Turn-2 instant-10-Drone blowouts while keeping it a huge comeback/swarm spell.

### B. Chronites Anti-Building Storm Watch (`#73` `CN3/SR1` Hit `90.0%` Core-15!)
- **What we found:** Pairing previously `0`-deck **`CN003 Extend/Contract`** (`Future L1`, `0`-cost, `(Play): Reduce a card's DUR by 2` — instantly killing `DUR 2` buildings/spells or popping `Chronite Capsule` into `5-ATK` `Shooting Star`) + **`CN031 Chronite Prism`** (`1 DMG` per 3 cards played) + **`CN057 Respawner`** (`0`-cost `DUR 3` free `<=1`-cost recursion every turn) + **`SR018 Deconstructor`** hit **`90.0%` (`54-6-0`)** on Core-15 (`8-0` vs `Even Kingdom`, `2-2` vs `Full Machines`, `1-3` vs `Drone Spam`).
- **Recommendation:** Do **not** nerf preemptively before Patch 1 lands, **but** watch `#73` immediately in our post-Patch-1 matrix — once `Drone Spam` comes down, `CN3/SR1` (`CN057 Respawner` at `0` cost / `DUR 3` + `CN003 Contract` at `0` cost `-2 DUR`) is the #1 candidate to inherit the throne!

### C. Pure Gene Hunters `L4` Surgical QoL (Zero Changes to `GHR01` Lore!)
- Respecting your lore pillar (`GHR01` stays `[L1]`/`[L3]` only!), `2`-starter Pure `GH L4` (`#62`) is already up to **`45.0%` Core-15 / `25.0%` Top-8 (`2-2` vs `Even Kingdom`)**.
- **If you want Pure `GH L4` nudged from `45%` into the `50%` A-tier band:**
  - **`GH019 Queen Beever` (`L3`, `A2`, `1/3`, `Front`):** Allow **`Region: Front` → `Any` (or `1/3` → `1/4` HP)**. Right now `Queen Beever` is forced into `Front`, where `3-DMG` `Wizard`/`Zapper` snipes kill it before it can tuck under a tank or generate Turn-2 Husks.
  - **`GH008 Persistent Plague` (`L2`, `A1`, `0`-deck card, `25.8%` in `GH-W4 #6`):** Relax *"if you control no Front cards"* to *"if your opponent controls more Front cards than you"* (or lower `A1` → `0`) — requiring an empty own Front clashes directly with Gene Hunters' need to keep Husks/hosts on Front!

### D. Pure Reanimators `L3–L4` Card-Pool Polish (`30.4%` Pure `RA L4` vs `68.3%` `RA2/MC2`)
1. **`RA022 Wandering Spirit` (`L2`, `B1`, `0/5`, `0`-deck card, `12.5%` in `RA-W5 #4`):**
   - Current `R (Auto): Draw 1, and your opponent Returns 1 to their hand` **mandatory-triggers every Regroup**, gifting midrange opponents their best dead card (`Wizard`, `Zapper`, `Comeback Champ`, `Overload`) straight back to hand!
   - **Suggestion:** Change to `R (Auto): Draw 1, and your opponent Returns 1 from their Discard to the bottom of their deck` (or `R (Use): ...` so the Reanimator player isn't forced to feed the opponent's hand).
2. **`RA020 Lonely Visage` (`L1`, `B1`, `1/4` vanilla Front Minion, `0`-deck card) & `1-HP` Sweep Vulnerability:**
   - Give `RA020 Lonely Visage` **`Living`** and/or **`Shelter` (or *"Adjacent 1-HP Reanimators minions take 1 less non-battle damage"*)**! That single flavorful text line gives Pure `RA L3–L4` an in-faction way to keep `3/1 Rune-Carved Cadaver`, `Ancient Archer`, and `Cursed Ritualist` from dying instantly to `1-DMG` `Mage` / `Firestorm` / `Drone Cannon` pings without buffing `RA2/MC2` `Zapper` builds!

### E. Unplayed Zal `T+2` Utility Spells (`ZL029 Subjugate` & `ZL030 Manipulate`)
- Even in `0`-Loyalty Pure Zal (`T=0`), `T+2` means playing the spell (`1` card) + discarding `2` hand cards = **`3` full cards from hand** (`4–5` cards in hybrid Zal decks!) for `0` board stats (`Subjugate` is also `DUR 0` one-turn-only, leading to `0-32` in `ZL-W5 #9`).
- **Suggestion:** Lower **`ZL029 Subjugate`** and **`ZL030 Manipulate`** from **`T+2` → `T+1`** (or give `Subjugate` `DUR 1` / `(Play): Draw 1`) so they can actually function as playable anti-combo / anti-L4 tech cards.

---

## 6. Bundled Playtest Roster Expansion (`61` → `74` Verified 40-Card CSV Decks)

We added the **13 cleanest, highest-signal Wave 4 & Wave 5 breakout archetypes (`#62–#74`)** to `data/playtest-decks.csv` → `src/data/raw/playtestDecks.json` (all `40` cards, `100%` scripted, `0` `CN019` loop cards):
- **New `Pure L4` (`#62–#65`):**
  - `#62` `GH L4: Human 2-Starter Husk, Jelleagle, Cube & Lifeform` (`45.0%` Core-15, `25.0%` Top-8, `2-2` vs `Even Kingdom`, ONLY `2` zero-cost starters!)
  - `#63` `SR L4: Enshroud, Reconstitute, Overload & Construct Scale` (`45.8%` Core-15, `AvgT=11.4`, `3-1` vs `Even Kingdom`)
  - `#64` `SR L4: Reforger, Reset, Puppeted Golem & Mana Leech` (`50.8%` Core-15, `37.5%` Top-8)
  - `#65` `CN L4: Chronite Prism, Extend, Expand & Shooting Star` (`58.3%` Core-15, `3-1` vs `Even Kingdom`)
- **New `Hybrid L2+` (`#66–#74`):**
  - `#66` `Hybrid GH3/SR1: 3-Starter Amorphous Mass, Beever & Lifeform` (`50.8%` Core-15 on `gen-042`, ONLY `3` zero-cost starters!)
  - `#67` `Hybrid GH2/AR2: Gene Vault, Comeback Champ, Maneater & Jelleagle` (`41.7%` Core-15)
  - `#68` `Hybrid GH3/RA1: Sacrificial Soul, 1-HP Slimalgae & Lifeform` (`42.5%` Core-15)
  - `#69` `Hybrid SR2/MC2: Collector, Zapper, Deconstructor & Conjure` (`85.0%` Core-15, `75.0%` Top-8, `0` `Drone Cannon`/`Defender`!)
  - `#70` `Hybrid AR3/RA1: Tired Tribal Beverage Distributor & Fighter` (`58.3%` Core-15, `46.9%` Top-8, `AvgT=12.7`)
  - `#71` `Hybrid AR2/CN2: Beverage Distributor, Tired Acolyte & Fighter` (`76.7%` Core-15, `53.1%` Top-8, `8-0` vs `Even Kingdom` lists!)
  - `#72` `Hybrid RA2/MC2: Embalmed King, Living Zapper & Collector` (`68.3%` Core-15, `57.8%` Top-8)
  - `#73` `Hybrid CN3/SR1: Contract, Chronite Prism & Deconstructor` (`90.0%` Core-15, `8-0` vs `Even Kingdom` lists, `2-2` vs `Full Machines`)
  - `#74` `Hybrid SR2/KG2: Anti-Meta Deconstructor, Mage & Sapper Tech` (`70.0%` Core-15, `8-0` vs `Even Kingdom` lists)
