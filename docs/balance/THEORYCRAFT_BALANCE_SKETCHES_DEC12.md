# Remnants Theorycraft Balance Sketches (Dec 12 — Pre-Bot-Upgrade Draft)

> **Status:** **Pure Theorycraft & Patch-1 Candidate Spec (`0` live data edits yet).** Per designer direction, Track 1 (`Bot Lab`) is upgrading bot play first (`docs/balance/BOT_COACHING_BRIEF_DEC12.md`), while the designer-refined **Patch 1 Candidates** below are queued for final timing/SPD sign-off before any Track 2 + Track 3 **Balance Patch Sync**.

---

## 0. Designer-Refined Patch 1 Candidate Spec (Dec 13 Review Notes)

| Card | Designer Direction | Track 3 Rules & Balance Review Verdict |
|---|---|---|
| **`MC004` Drone Cannon** | `HP 4 → 3` (keep `1M 2P` & `Initialize`) | **Ready / Clean (`seedTabs.json` only):** Puts Drone Cannon cleanly into `Fireball` (`3 DMG`), `Implode` (`<=3 HP`), `Zapper`, and `3-ATK` combat range without breaking Machines' tempo engine. |
| **`MC013` Defender** | `Store 4 → Store 3` & `S (Auto): Heal 1 HP` (replacing `Set HP to 4. Initialize`) | **Ready / Clean (Track 2 hook + `seedTabs.json`):** Keeps `1M 2P`, `0/4` stats, and `Discharge 2` intercept intact while allowing multi-turn combat damage to stick. |
| **`MC002` Jumpstart** | `Cost 0 → Cost 1P` | **Ready / Clean (`seedTabs.json` only):** Still playable on Turn 1 after `S (Use): +1M +4P` (netting `+1P, +1M, +1 Drone` instead of `+2P`), preventing `0-Power` tap-out extensions without killing Machines' opening curve. |
| **`MC006` Firewall** | **Hold off (no change for now)** *(if ever nerfed to `1 DMG`, lower Cost from `8P` to keep archetype viable)* | **Agreed — Hold:** Trimming `Defender`, `Drone Cannon`, and `Jumpstart` should already bring `Firewall` builds into an interactive range without killing a fun build-around. |
| **`KG001` Firestorm** | `(Hand): Pay 2 → Pay 1` (keep self-hit + self-destroy on early `(Hand)` play); `E (Exh)` final `1 DMG × kills` **cannot hit opponent player** (`"Deal 1 DMG to a card..."`) | **Ready / Clean (Track 2 target filter + `seedTabs.json`):** Requiring `LV8` raw (or `LV7` with `KG018` Wizard!) for emergency `(Hand)` mode and keeping `E (Exh)` bonus burn strictly on cards curbs Even Kingdom's inevitable End-phase face reach while preserving its board-wipe identity. |
| **`SR015` Lockdown** | `LR2 → LR3`, `1MP`, **`SPD 1` (review `SPD 1` vs `SPD 2`!)**:<br>`(Hand): Obliterate this card to immediately cancel and prevent the effects of a card until your next Start phase. Repliable`<br>`G/R (Exh): Drain 2 to prevent a card from triggering or activating any of its effects and prevent it from unexhausting until your next Start phase. Can’t target the same card twice in a row` | **Check `SPD 1` vs. `SPD 2` Threshold:** Under the Speed Floor rule, at **`SPD 1`** `(Hand)` Lockdown can cancel `0-SPD` minions/buildings and `1-SPD` cards, **but cannot Reply to `SPD 2+` spells/abilities** (`Firestorm` `SPD 2`, `Reboot` `SPD 2`, `Overload` `SPD 2`, `Planar Hopper` `SPD 2`). If intended specifically as an anti-minion/building/slow-spell mute (leaving `SPD 2–3` spells to `SR009` Dispel `SPD 3`), `SPD 1` is great; if it should also stop `SPD 2` threats at `L3`, bump to **`SPD 2`**. *(Zero of the 51 bundled decks break on `LR2 → LR3`!)* |
| **`SR013` Numb** | Keep `(Hand)` (`1MP, SPD 2`); rework bottom to:<br>`G/R (Exh): Drain 1 to exhaust up to 3 minions with 1 or less HP. Repliable` | **Crucial Phase-Window Catch (`GA #6`!):** Because enemy minions automatically unexhaust at the opponent's `S` phase, exhausting them on **your own** `G`/`R` turn doesn't stop their next attack—and under `GA #6`, **`G/R (Exh) ... Repliable` cannot be activated during the opponent's Combat (`C`) phase**! An opponent with `1/1` Drones on board can skip playing cards in `G`, attack in `C` (where `G/R` is illegal!), and develop in `R`. **Fix:** Either widen the phase to **`G/C/R (Exh)`** (so it can Reply to the first declared attack in `C` and exhaust 3 other ready `1/1`s!), **OR** keep `G/R (Exh)` and add `"and prevent them from unexhausting at their next Start phase"`. |
| **`SR004` Regenerate** | Remove `S` phase lockout on `(Hand)` effect | **Already Clean in Repo!** Both `src/data/raw/seedTabs.json` and `src/engine/cards/sorcerers.ts` already have `(Hand): Obliterate this card...` usable in all phases (`S/D/G/C/R/E`) with no `S` lockout (only an older external sheet/PNG had `S (Hand)`). |
| **`GH015` / `GH024`** | Hold card-only GH buffs (`Roaming Researcher`, `Assimilating Amoeba`) until post-Bot-Lab GH data | **Agreed — Hold for Smarter GH Bot Data.** |

---

## 1. Machines: Surgical Levers for Drone + Ping / Pacifist Combo (Respecting the Knife-Edge)

**Design Constraint:** Machines historically swings hard between S-tier and bottom-tier because its dual-resource (`Material` + fading `Power`) assembly line *must* get online quickly or it collapses after a wipe. Therefore, **avoid touching `MCR01` core resource generation (`S (Use): +1M +4P`, `[L1] GS: +2M`, `[L3]` unexhausted Drones)** unless gentler card-level trims prove insufficient.

Instead, target the specific **non-interactive force-win triangle** (`Jumpstart` Turn-1 burst + `Drone Cannon` / `Infiltrator` unavoidable face burn + `Defender` / `Firewall` unbreakable `0-ATK` thorns wall):

| Option | Target Card | Current | Theorycraft Sketch | Why It Preserves Machines' Soul While Opening Counterplay |
|---|---|---|---|---|
| **M-A (Lightest)** | `MC004` **Drone Cannon** | `1M 2P`, `0/4`, `S (Auto): Destroy 1 Drone -> 2 DMG to target. Initialize` | **`HP 3`** (or drop `Initialize` so first shot fires on Turn 2 `S`) | Keeps the full Drone-artillery engine intact, but `3 HP` lets `Fireball` (`3 DMG`), `Implode` (`<=3 HP`), `Zapper` (`3 DMG`), or a `3-ATK` fighter actually answer it; dropping `Initialize` gives opponents 1 turn to clear Drones before eating `2` burn. |
| **M-B (Wall Trim)** | `MC013` **Defender** | `1M 2P`, `0/4`, `Store 4`, `S (Auto): Set HP to 4. Initialize`, `Discharge 2` intercept | **`Store 3`** and `S (Auto): Heal 1 HP` (or **`Cost 1M 3P`**) | Right now Defender is simultaneously a `1M 2P` `0/4` full-auto-healing wall, a `Store 4` battery, *and* a repeatable attack interceptor (`88.2%` DrawWR, `#1` card in 6,960 games). `Heal 1` instead of full `Set HP to 4` lets chip/multi-attacker decks wear it down over 2 turns. |
| **M-C (Burst Trim)** | `MC002` **Jumpstart** | `Cost 0`, `DUR 0`: `+2P, +1M, +1 Discard Drone` (`2` exit self-DMG) | **`Cost 1P`** (still nets `+1P, +1M, +1 Drone`) *or* **`3` exit self-DMG** | `3` exit self-damage makes playing `2x–3x Jumpstart` (`6–9` self-damage!) genuinely risky against aggro/ping decks instead of free Turn-1 velocity, without slowing a single-copy opening. |
| **M-D (Pacifist Lock)** | `MC006` **Firewall** | `Cost 8P`, `SPD 1`, `DUR 2`: `0-ATK` / no-ATK allies deal `2 DMG` to attackers *before* battle | **`1 DMG`** pre-battle (or **`DUR 1`**, or **minions only** rather than minions *and* buildings) | At `2 DMG` pre-battle across *all* `0-ATK` minions and buildings for 2 full turns, `Defender` + `Palisade` + `Drone Cannon` vaporize any `<=2 HP` attacker before combat damage even happens (`MC3/KG1` `88.3%` WR without attacking once). |

---

## 2. Even Kingdom (`KG001` Firestorm) & `Kingdom L2 / Chronites L2` Watchpoints

### A. `KG001` Firestorm (If Even Kingdom Remains Oppressive Once Bots Push `LV7–9`)
Currently `Firestorm` (`LV9`, `SPD 2`, `DUR 0`) solves *both* halves of Even Kingdom's gameplan in one card: `(Hand): Pay 2` bails out skipped Turn 1–3 combat as early as `LV7`, while normal `LV9` `E (Exh)` wipes `3` bodies (`3, 2, 1` DMG) + `1` Spell **and** converts those kills into **`3–4` direct face damage**.

- **Sketch F-1 (Keep Board-Control Power, Trim Direct Face Burn):**
  - Change final clause from `"Deal 1 DMG to a target for each card destroyed by this card this turn"` → **`"Deal 1 DMG to a card for each card destroyed by this card this turn"`** *(keeping `(Hand): Pay 2` self-damage explicit: `"deal 1 damage to yourself for each card destroyed..."`)*.
  - *Effect:* `Firestorm` stays the ultimate battlefield cataclysm, but Even Kingdom has to close the last `3–4` player HP via actual board presence (`Castle`, `Knight`, `Crossbowman`, `Charger`) rather than inevitable End-phase spell burn.
- **Sketch F-2 (Cap Splash / Delay Emergency Mode):**
  - Change `(Hand): You may Pay 2...` → **`(Hand): You may Pay 1...`** (`LV8` emergency floor instead of `LV7`, buying opposing aggro/midrange 1 critical turn before the emergency board reset comes online).

### B. `Kingdom L2 / Chronites L2` Contingency Sketch (Watch Only)
- Why `KG2/CN2` is so clean: `KGR01 [L2]` (`Pay` reduces *all* cost types, turning `KG029 Tax Collector` / `Quarry` / `Wealth` into free `CN` discard-cost waivers!) + `CNR01 [L2]` (`+1` draw & safe `Past` sniping).
- **Contingency lever (only if human play confirms it crowds out other hybrids):** Clarify/cap `[L2] Pay` on `CN` costs so `Pay` reduces resource numbers (`MP`, `M`, `P`, `C`, `B`, `LV`, `T`) or caps non-Kingdom reduction at `1` at `[L2]` (full reduction at `[L3]`). No action needed until post-coaching human & bot verification.

---

## 3. Spell-Themed Sorcerers & `SR015` Lockdown Rework Concepts

**Why Pure Spell-Sorcerers Lags `Minion Sorcs` Today:**
In Remnants, Back spells have no HP and do not block `Front` (`GA #11`), while Sorcerers' signature removal spells (`SR009 Dispel` `Drain 5`, `SR014 Implode` `Drain 5`) are **expensive single-target artillery** that get overrun by wide `1–2 HP` boards before Turn 5—unless the mage packs `14–18` minions.

Because **`SR015` Lockdown (`Sorcerers L2`, `Cost 1MP`, Back Spell)** is already slated for rework (moving away from exact `#1..#5` slot-index memory), it is the **ideal slot** to give Spell-Themed Sorcerers an iconic, interactive anti-rush tool *without* enabling infinite Turn-30 prison stalls:

| Concept | Proposed `SR015` Lockdown Text (`Sorcerers L2`, `Back Spell`) | How It Helps Spell-Sorcerers Without Stalling Forever |
|---|---|---|
| **L-1: Gravity Ward (Anti-Swarm Tax)** | `Cost 1MP`, `SPD 2`, `DUR —`<br>`G/R (Exh): Drain 2 to choose up to 2 opposing Front cards. Until your next Start phase, they can’t attack or move, and their abilities can’t be activated. Repliable` | Buys a Spell-Sorcerer a clean tempo turn against 2 attackers at `SPD 2` (`Repliable` in Combat before attacks declare!) while costing `2` attached MP per turn so it requires active MP engine feeding rather than locking 5 slots forever. |
| **L-2: Arcane Barrier Projection (Spell-Deck Front Shield)** | `Cost 1MP`, `SPD 2`, `DUR —`<br>`(Auto): While this spell has 1 or more attached MP and you control no Front minions, opposing attackers deal 1 less battle damage to you`<br>`G/R (Exh): Drain 2 to exhaust an opposing card and prevent it from unexhausting at its next Start phase. Repliable` | Directly rewards **minion-light Spell-Sorcerers** (`"while you control no Front minions"`—zero buff to `Minion Sorcs`!) by blunting `1/1` Drone/token chip swarms while locking down one tall threat. |
| **L-3: Spell-Resonance Pulse** | `Cost 2MP`, `SPD 2`, `DUR —`<br>`G/R (Exh): Drain X (up to 3, minimum 1) to deal 1 damage to up to X different Front minions and prevent them from using (Exh) abilities until the end of the turn. Repliable` | Gives Spell-Sorcerers a scalable `1-DMG` sweeping answer to `1/1` Drones, `Archers`, `Clowns`, and `1-HP` Reanimators specialists that `Drain 5` single-target spells currently miss. |

*(Companion micro-buffs worth watching after bot upgrades: `SR021 Repeater` `3MP, 2 HP` → `2MP, 3 HP` so spell/ETB decks can afford to deploy it, and `SR004 Regenerate` `G/R (Exh)` drawing 1 card when `Drain 3` is paid so defensive healing doesn't put Spell-Sorcerers down a card.)*

---

## 4. Gene Hunters: Supporting `LR3`–`LR4` Chasers *Without* Adding `[L2]`/`[L4]` Rules

**Canonical Design Pillar (Confirmed by Designer):**
`GHR01` intentionally has **no `[L2]` and no `[L4]` Faction Rules**—Gene Hunters are biological assimilators meant to splice into everything (`L0`, `[L1]`, `[L3]`), while `L4` exists for players who specifically want to build around `LR4` card payoffs (`GH013 Gene Converter`, `GH015 Roaming Researcher`).

Once Track 1 teaches the bot to **tuck `Gene` engines under durable/Back hosts** and **tutor `Slimalgae`/`Dinomoss` with `Roaming Researcher`**, we should re-measure Pure `GH L4` first. If `LR3`/`LR4` chase cards still need a nudge on the human/bot side, clean **card-only** options (zero `GHR01` changes!) are:
1. **`GH015` Roaming Researcher (`LR4`, `Cost A2`, `—/2`, `DUR 3`):** Bump `HP 2` → **`HP 3`** (or `DUR 4`) so the premier `LR4` build-around survives a `2-DMG` snipe on the turn it comes down before its `S (Auto)` deck-to-Absorb tutor fires.
2. **`GH024` Assimilating Amoeba (`LR3`, `Cost A3`, `0/1`):** `Cost A3, 0/1` → **`Cost A2, 1/3`** (or `0/3`) so its signature *"battle and both survive → Absorb the opposing card and turn its text into a Gene!"* dream actually happens in live games without needing 3 prior buffs.
