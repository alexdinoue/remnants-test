# Track 3 → Track 1 Bot Lab Coaching Brief (Dec 12 Designer Playbook Pass)

> **Purpose:** Actionable AI coaching specification from designer review + 6,960-game telemetry audit, prepared by **Track 3 (`Card Balance & Meta Lab`)** for **Track 1 (`Bot Lab & AI Evolution`)**.
> **Core Goal:** Close the remaining multi-turn / faction-specific tactical gaps in `src/sim/ai/hybridBot.ts` and `src/sim/ai/factions.ts` **before** we commit to card-stat balance changes, so we measure real card power rather than 1–2-ply heuristic blind spots.

---

## 1. Priority #1 Deep-Dive: Gene Hunters Complete Mechanical Playbook

> **Designer Note:** Gene Hunters intentionally have **no `[L2]` and no `[L4]` Faction Rules** on `GHR01` (lore-wise they assimilate everything rather than acting as a pure mono-faction, while `LR3`/`LR4` cards exist for players chasing deep GH combos). Right now `hybridBot.ts` misses several core GH primitives that human players rely on.

### A. Four Concrete Bugs / Hard Caps Found in `src/sim/ai/hybridBot.ts`

1. **`GENE_GR_FIELD_ABSORB` (`G/R (Use): Choose a card and Absorb another card on your field`) is unscored (`default: 18`) and lacks host-vs-payload directionality:**
   - **Human rule ("Tuck Engines ASAP"):** A card's `Gene` text is **inactive while that card sits face-up as a standalone board unit**—it *only* turns on once that card is **Absorbed underneath a host**! Leaving `1-HP` `GH012 Replicating Slimalgae` (`Gene D (Auto): Consume 1 to draw 1 card`), `GH009 Failed Merge`, `GH026 Toxiguana`, `GH014 Carnivorous Fungus`, `GH002 Evergrowing Dinomoss`, or `GH006 Jelleagle` exposed on the field leaves them vulnerable to `1-DMG` pings *and* leaves their `Gene` text turned off.
   - **What the bot must do:** Immediately use `GENE_GR_FIELD_ABSORB` (or play an `A1`/`A2` host onto them) to **tuck `Gene`-bearing engines underneath a durable or untouchable host**:
     - **Best hosts:** High-HP walls (`GH028 Rotting Refuse` `0/6`, `GH017 Gene Vault` `—/4`, `GH020 Gene Purger` `1/4`, `GH026 Toxiguana` `0/4`, `GH018 Raptortoise` `-1/-2` DMG reduction), **`Back`-row cards protected by a `Front` blocker** (`GH030 Bio Gel` `Cost 0, —/3, DUR 4` in `Back`!), or no-HP/spell hosts where legal.
     - **Never invert the tuck:** Never make a fragile `1-HP` or `1-DUR` card absorb a `0/6` tank or absorb a stack of valuable `Gene` cards onto a host about to die at `0 DUR` (unless intentionally triggering `[L3]` Husk orphan pop-outs or `GH009 Failed Merge`!).
2. **`GENE_L3_MOVE_ANY` (`[L3] G/R (Use): Move an Active card that can be placed Any to an open slot in Front or Back`) is hardcoded to `-25` (`hybridBot.ts:1193`):**
   - **Un-ban `GENE_L3_MOVE_ANY`!** At `[L3]`, Gene Hunters can freely reposition `Any`-region cards every `G` and `R` phase:
     - Move damaged tanks or valuable `Any` draw/tutor buildings (`GH013 Gene Converter`, `GH015 Roaming Researcher`, `GH012 Slimalgae`-hosts) **out of `Front` into `Back`** behind fresh Husks before passing turn.
     - Move freshly grown `Any` combat monsters (`GH007 Ultimate Lifeform`, `GH024 Assimilating Amoeba`) **into `Front`** for `Combat`, or back to `Back` in `R` if needed.
3. **`GENE_GR_HAND_TO_HUSK` is hard-capped at `handHusks === 0` (`hybridBot.ts:1191`):**
   - When holding an `A2` or `A3` payoff (`Replicating Slimalgae`, `Gene Converter`, `Roaming Researcher`, `Raptortoise`, `Queen Beever`, `Violent Bunker`, `Assimilating Amoeba`) on an empty board at `[L1]+` (`Repeatable`!), the bot **must** be willing to create **2 Husks** in hand (pitching duplicate/excess/off-curve cards), play both `0`-cost Husks, and immediately drop its `A2` engine on Turn 1–2!
4. **Exception Warning — `GH003` Latent Potential & `GH027` Gene Wrangler Suppress `Gene` Effects:**
   - Both `GH003` (until you pay `Consume 2` on `(Play)`) and `GH027` (`Gene (Auto): Prevent all other Gene effects on or Absorbed by this card`) **blank all `Gene` effects** on the stack! Never tuck `Slimalgae` / `Dinomoss` / `Fungus` under `GH027`, and always pay `GH003`'s `Consume 2` unlock when holding/stacking beneficial Genes.
5. **Continuous Fuel Buffering & Host-Health Transfer for Priority `Consume` Engines (`Slimalgae` Anti-Cannibalization Rule!):**
   - **Critical Failure Mode to Fix:** `GH012 Replicating Slimalgae`'s `Gene D (Auto): Consume 1 to draw 1 card` is mandatory (`(Auto)`). If a host has **only `Slimalgae` absorbed under it (`absorbedCards.length === 1`)**, then at the next Draw phase `Slimalgae` is forced to **Consume itself** and dies after drawing 1 card!
   - **Three-Part Fueling Discipline:**
     1. **Keep `>= 1–2` Expendable Fuel Cards Absorbed *Alongside* Priority `Consume` Genes:** Whenever a host carries a repeatable `Consume` Gene (`GH012 Slimalgae`, `GH014 Carnivorous Fungus`, `GH002 Evergrowing Dinomoss`, `GH010 Consumption Cube`, `GH015 Roaming Researcher`), actively feed extra Husks/fodder **into that same host stack** via `GENE_GR_FIELD_ABSORB` (or co-tuck self-fueling Genes like `GH002 Dinomoss` `E (Auto): Absorb discard as Husk` / `GH004 Zomblight` `E (Auto): Absorb top-deck as Husk`) so `nonEngineFuelUnderHost >= 1` before ending turn!
     2. **Strict `Consume` Target Protection:** When selecting which attached card(s) to Consume, **always Consume expendable Husks and non-`Gene` face-up fodder FIRST**, and protect core repeatable `Gene` engines (`Slimalgae`, `Dinomoss`, `Fungus`, `Gene Converter`, `Researcher`) **LAST** so the engine never cannibalizes itself while fuel exists.
     3. **Host Health & `DUR` Migration:** A stacked `Gene` host must stay healthy! If a host carrying `Slimalgae` + fuel drops to low HP (`<= 2 HP` in `Front`) or `1 DUR`, either retreat it to `Back` (`[L3] GENE_L3_MOVE_ANY`), heal/extend it (`Infuseal` / `Researcher` / `Dinomoss`), or **absorb the entire weakening host (with all its attached Genes + fuel!) underneath a fresh healthy host** (`0/6` `Rotting Refuse` in `Front` or `0`-cost `—/3, DUR 4` `Bio Gel` in `Back`).

### B. High-Leverage Card Interactions Track 1 Should Teach the GH Evaluator

- **`GH015` Roaming Researcher (`LR4`, `S (Auto): Search your deck for a card, then Absorb it`):**
  - This is Pure `GH L4`'s premier tutor: every Start phase it pulls **any card from your 40-card deck directly underneath itself** (bypassing its `A2`/`A3` play cost and activating its `Gene` text immediately!).
  - **Tutor priority order:**
    1. `GH012 Replicating Slimalgae` (immediately fires `Gene D (Auto): Consume 1 to draw 1` in the very next phase `D`!)
    2. `GH002 Evergrowing Dinomoss` (`Gene G/R (Use): Consume 1 -> +2 DUR` + `>= 4 DUR` destruction/obliteration immunity on Researcher!)
    3. `GH014 Carnivorous Fungus` (`Gene G (Use): Consume X -> X+1 DMG` repeatable removal) or `GH009 Failed Merge` (2-Husk death insurance).
- **`GH013` Gene Converter (`LR4`) Combo Shell (`Gene Converter Heaven`):**
  - Keep `GH013` in `Back` behind a Husk/`Rotting Refuse`. While active, **all non-GH cards in hand convert their play cost to `Absorb floor(avgCost)`** (`0`-avg-cost or `1`-avg-cost Zal/off-faction cards become `A0` or `A1`, and each non-GH play draws 1 card at `-1 DUR` or `-1 HP`!).
  - Pair with `GH001 Infuseal` / `GH015 Researcher` / `GH002 Dinomoss` HP/DUR sustain so `Gene Converter` doesn't self-kill after 3 plays, and prioritize stealing/playing opponent-owned cards (`ZL008`, `GH010 Consumption Cube` `R (Exh)` -> `Gene E (Use)` to hand, `GH024 Amoeba`) when `GH013` is tucked as a `Gene` (`+2 player HP` per opponent-owned card played).
- **`Consume` Face-Up Cards vs. Husks (`GHR02` Keyword Mastery):**
  - When you **Consume a non-Husk (face-up) attached card**, `GHR02` lets you **play that Consumed card onto an open Front/Back slot as a `0/1` Husk instead of destroying it**!
  - Teaching the bot's Consume target selector to **prefer Consuming non-`Gene` face-up absorbed cards** (when open board slots exist) turns every `Consume 1` into **net-0 board material loss** (the consumed card pops right back onto the field as a fresh Husk blocker / fresh `A1` fuel!).
- **`GH009` Failed Merge (`Cost 0`, `LR1`):**
  - Never leave `Failed Merge` un-absorbed if you can tuck it! Its `Gene (Auto)` triggers when the card providing the Gene is **orphaned or destroyed** (including when **Consumed** or when its host dies!), popping **2 free Husks from the top of your deck** (+2 card/material advantage for `0` cost).

---

## 2. Priority #2 Deep-Dive: Arena Mid/Late-Game Crowd Floating (`AR019` Dino & `8C` Payoffs)

### Root Cause of `87%–94%` Top-End Stranding in Current Bot Runs
1. **`hybridBot.ts:1160` caps `ARENA_D_SIDELINE` at `crowdCount < 4`:** Slow/Ramp/Combo Arena decks need **5–7+ Crowd Members** in mid-to-late game—only `BLITZ_LOW` aggro decks should cap at `2–3`.
2. **`hybridBot.ts:979–992` prematurely taps Crowd Members during own `G`/`R` phase (`+35` score):** Whenever the bot holds *any* Cheer/Boo card (e.g. `8C` `Fan Favorite` or `12B` `Desperation Dinosaur`) with only 3–4 Crowd Members, it taps all Crowd Members during its own `G`/`R` phase, still can't afford `8C`/`12B`, **loses all banked Cheers/Boos to its own `E (Auto)` cleanup**, and enters the opponent's turn with **0 unexhausted Crowd Members**!

### Exact Human Play Pattern to Implement
- **Rule 1 (Own-Turn Threshold Check):** During your **own** `G` or `R` phase, **ONLY** tap Crowd Members (`EXHAUST_CROWD_MEMBER`) if `currentPool + unexhaustedCrowdCount (+ convertible 2:1 C/B)` is **actually >= the cost of a legal play/ability you intend to execute this phase**! Otherwise **HOLD Crowd Members unexhausted** through `E` into the opponent's turn!
- **Rule 2 (Opponent-Turn Float & Double-Dip):** Because `ARR01 E (Auto): Destroy all unused Cheers and Boos` only runs on **your own** End phase (`GA #12`), any Cheers/Boos generated during your **opponent's turn** **persist into your upcoming turn**, while all your Crowd Members **unexhaust at your Start phase (`S`)**!
  - During the **opponent's turn** (ideally in a late Reply Window, e.g., `C` or `R`/`E` Reply Opportunity—or any opponent Reply Opportunity once they commit an action, since Crowd Members ignore Speed Floor and batch-exhaust!), tap all ready Crowd Members toward the `C` or `B` payoff in your hand (`+4..6` resources), untap at `S`, and tap **again** in `G` (`+4..6` more = **`8..12` Cheers/Boos** from just 4–6 Crowd Members, *plus* any Boos/Cheers from combat/wipe deaths = **3 turns' worth of resources on one explosive turn**!).
- **Rule 3 (`AR019` Desperation Dinosaur Payoff Valuation):** At Arena `[L2]+`, `Desperation Dinosaur` (`12B`, `8/10`, destroy-immune) enters **unexhausted**, wipes the board, immediately swings in `C` for **`8` damage**, and `C (Auto)` **replays up to `8` Crowd Members from your Discard**—instantly rebuilding your entire Crowd engine! Score `AR019` as a game-winning priority line whenever `float + wipe Boos + own-turn taps >= 12B`.

---

## 3. Priority #3: Even Kingdom `LV7–9` Push & `KG001` Firestorm Sequencing

- **Continue Double-Leveling (`KINGDOM_S_LEVEL_UP`) Past `LV6` When Holding `LV8`/`LV9` Win-Cons:**
  - Currently `hybridBot.ts:1148` blocks `[L2] S (Use)` whenever `readyAtk > 0` or `kingdomLv >= 6`.
  - If the deck runs `KG001 Firestorm` (`LV9`, playable at `LV7` via `(Hand): Pay 2`) or `KG009 Castle` (`LV8`), and player HP is safe (`> dangerHpThreshold`), Even Kingdom should willingly skip `1–2` points of incidental `Front` chip damage to hit **`LV7` on Turn 3–4** and **`LV9` on Turn 4–5**.
- **`KG001` Firestorm Two-Mode Mastery:**
  1. **Mode A (`LV7–8` Emergency Stabilizer — `(Hand): Pay 2`):** When opponent controls `>= 2–3` threatening board cards and player HP can safely absorb the self-targeted final `1 DMG × kills` recoil, fire `(Hand): Pay 2` at `LV7+` to wipe 3 enemy units + an enemy Back Spell in one shot.
  2. **Mode B (`LV9` Normal Play -> `E (Exh)` Repeatable Finisher):** At `LV9`, play `Firestorm` normally (`DUR 0` stays active until `E` Step 31, or longer if `KG029 Tax Collector` adds `+1 DUR`!), fire `E (Exh)` assigning `3, 2, 1` damage to **maximize total card kills** (+ optional distinct enemy Spell destroy), and send the final `1 DMG per destroyed card` **straight to the opponent's face** for lethal reach (or to finish a key engine).

---

## 4. Priority #4: Reanimators, Spell-Sorcerers & Anti-Meta Tech Targeting

1. **Reanimators (`src/sim/ai/factions.ts` & `hybridBot.ts`):**
   - **Strict Bury Cost Priority:** When paying `B1`/`B2`/`B3` from hand, always pitch **`isCantPlayFromHandCard` (`RA001`, `RA010`, `RA013`, `RA016`, `RA019`) FIRST** (or a `hasLiving` card when `livingBuryDrawsThisTurn` still has an active `OPT` / `[L4] Repeatable 1` draw available!).
   - **Opponent-Turn `Living` `OPT`:** Remember `Living` Bury draw works **once on opponent's turn too** if an effect Buries a `Living` card on their turn.
   - **Protect Reanimate Enablers:** Do not spend `RA011 Summoning Stone` or `RA002 Master Animator` to pull a `0/1` fodder unit when a `3/1` `Rune-Carved Cadaver`, `Ancient Archer`, `Skeletal Scholar`, or `Returned Demolitionist` (when opponent controls a key Building!) is in Discard.
2. **Spell-Themed Sorcerers & Anti-Meta Tech Cards:**
   - **`SR018` Deconstructor Building Snipe:** Whenever opponent controls an active Building (`Collector`, `Recycler`, `Pylon`, `Farmstead`, `Keep`, `Time Siphon`, `Palisade`) and `Deconstructor` has `>= 1` attached MP (or `Mana Battery` HP >= 2!), prioritize targeting that **Building** with `G/R (Use): 1 DMG` + chaining `Drain 1 -> +3 DMG` (**`4 DMG` one-shot kill bypassing Front blockers!**).
   - **`KG019` Sapper:** Recognize Sapper can **attack opponent Back Buildings directly past Front blockers for `4` damage**, and can activate `C (Use)` (`Repliable`!) mid-battle to deathtouch-trade into massive Front threats (`Defender`, `Zapper`, `Immortal Construct`).
   - **`AR012` Maneater (`3B`):** Only play `Maneater` when opponent controls **`>= 2` (ideally `3`) cards with `<= 1 HP`** (`Drones`, `Archers`, `Husks`, `Clowns`) so it wipes enemy board presence (and generates `+2..3 Cheers`!) rather than eating your own minion.
   - **`SR010` Mimic:** Copy the highest-value Front minion on either side of the board when holding `X-1` MP so Spell-Sorcerers establishes an undying Front blocker that reverts safely to `Back` instead of dying.
