# Deck-Based Gameplan AI Specification (`src/sim/ai/gameplan.ts`) — Dec 14, 2026

> **Goal (Designer Brief):** Break `champion` / `hybridBot` out of purely myopic generalist 1–2 ply evaluation by adding a **dynamic Deck-Based Gameplan Strategist Layer** that inspects *any* 40-card deck (bundled or custom player brew — zero deck-ID hardcoding!) at match start and continuously updates a live **Strategic Posture & Multi-Turn Plan** throughout the game.

---

## 1. Core Architectural Principle: Dynamic Deck Introspection (No Locked Deck IDs)

At `START_MATCH` (or lazily cached by a deterministic hash of `loyalty + usesZal + sortedDeckplusHandDiscardBoardIds`), `inferDeckGameplan(player, opponentLoyalty, opponentUsesZal, cardCatalog)` computes a **`DeckGameplanProfile`** purely from the player's **40 cards + declared Loyalties + Faction Rules**:

### A. Macro Archetype & Primary Win-Condition Classification (`WinConArchetype`)
1. **`SWARM_COMBO_RUSH`** *(e.g. `Drone Spam`, `Keep Vanilla Cantrip Legion`, `0-Loyalty 2/2 Void Blitz`, `Agro AR3/KG1`)*:
   - High density of `0–1` cost bodies/token generators (`Recycler`, `Jumpstart`, `Lost Crowd Member`, `Opening Combatant`, `Sympathizer`, `Purity` + Void fodder) + wide multipliers (`Pylon`, `Keep`, `Strengthen`, `Send in the Clowns`, `Command Expansion`, `Zal Home`).
   - **Win Con:** Maximize Front slot occupancy + global/buffed combat swings by Turn `4–6`; spend cards aggressively for tempo unless opponent telegraphs a board wipe.
2. **`RAMP_INEVITABILITY_SCALE`** *(e.g. `Even Kingdom`, `KG L4 Noble Cavalry`, `Arena Ramp` w/ `12B Dinosaur`, `SR L4 Enshroud + Reconstitute + Construct`, `GH L4 2-Starter Husk + Ultimate Lifeform`)*:
   - High-cost game-ending inevitability bombs (`Firestorm LV9`, `Castle LV8`, `Desperation Dinosaur 12B`, `Fan Favorite 8C`, `Immortal Construct` + `Enshroud`/`Reconstitute`, `Ultimate Lifeform A4`, `Nuclear Plant` + `Destruction Protocol`) paired with ramp/stall bridges (`KGR01 [L2]` double-level, `Crowd Members`, `Palisade`/`Rotting Refuse`, `Enshroud`, `Slimalgae`).
   - **Win Con:** Survive Turns `1–3`, **conserve ramp/floating resources across turns** until hitting the decisive Turn `4–6` power spike, and never throw away inevitability bombs to early chip taxes!
3. **`BURN_ARTILLERY_TEMPO`** *(e.g. `CN3/SR1 Contract + Chronite Prism`, `MC L4 Zapper + Striker`, `SR2/MC2`, `SR2/KG2`, `CN2/KG2 Past-Row Chimera Sniper`)*:
   - Repeatable non-combat damage & building hate (`Chronite Prism`, `Looper`, `Zapper`, `Striker`, `Fireball`, `Wizard`, `Crossbowman`, `Deconstructor`, `CNR01 [L2]` Past attack, `Watchtower`, `Monument`).
   - **Win Con:** Deny enemy resource buildings (`Collector`, `Pylon`, `Quarry`, `Repeater`, `Gene` hosts) on Turns `1–3`, then pivot all repeatable pings + overkill to lethal player burn as soon as `oppHp <= twoTurnReach`!
4. **`ATTRITION_PRISON_CONTROL`** *(e.g. `Pure 0-Loyalty Zal Barracks/Monument/Monolith`, `Wacky #3 Void Anchor Mill-Lock`, `Wacky #4 Zero-Attack Firewall`, `RA L4 Wandering Spirit / Mausoleum`)*:
   - Defensive walls/locks (`Zal Monolith`, `Firewall`, `Palisade`, `Defender`, `Stall`, `Enforcer`, `Inhibitor`, `Outlaw`, `Manipulate`, `Wandering Spirit`) + slow inevitable drain (`Monument` `+1 HP` & `1 DMG`, `Infiltrator`, `Mana Destruction` + `Void Anchor`).
   - **Win Con:** Stabilize life total (`myHp` is the primary resource!), blank enemy combat ATK, never over-extend into disadvantageous trades, and grind out via inevitable chip/mill.
5. **`GRAVEYARD_RECURSION_ENGINE`** *(e.g. `RA L4 Summoning Stone / Necronomicon`, `RA2/MC2 Embalmed King & Living Zapper`, `SR2/RA2 Animated Repeater`, `0-Loyalty Zomblight + Mirror`)*:
   - `Bury`/`Discard` self-mill (`Tired Mason`, `Gravedigger`, `Hardened Skeleton`, `Monument` loot) feeding free reanimation (`Sacrificial Soul`, `Animated Foundation`, `Phantom Estate`, `Summoning Stone`, `Embalmed King`, `Zomblight`).
   - **Win Con:** Pitch *high-payoff reanimation targets* (`Zapper`, `Repeater`, `Skeletal Scholar`, `Chimera`, `Mirror`) into Discard first before activating reanimators, and respect `RAR01`'s `2` RA-hand-plays/turn cap!

---

## 2. The Six Required Tactical & Strategic Capabilities

### Skill 1 — Gameplan-Driven Package Mulligans (`choosePackageMulligan`)
Upgrade `chooseMulliganIndices` from independent per-card scoring to **7-card opening hand package evaluation**:
1. **Role Quotas by Archetype:**
   - Every opening hand wants **Turn-1 proactive setup** (at least one `Turn-1` play or ramp/resource enabler) + **1 bridge/interaction piece** + **at most 1 high-curve win-con payoff**.
   - **Duplicate Clump Penalty:** Mulligan redundant `2nd/3rd` copies of `Unique` cards (`Keep`, `Castle`, `Monolith`, `Manipulate`, `Chimera`, `Purity`, `Necronomicon`, `Comeback Champ`, `Fan Favorite`) and `2nd+` copies of late-game `LV7+` / `8C+` / `10P+` finishers (`Firestorm`, `Dinosaur`, `Reboot`, `Destruction Protocol`).
   - **Combo Pair Synergy Retention:**
     - *Gene Hunters (`2–3` Starter builds):* Keep `A1/A2` engine (`Slimalgae`, `Queen Beever`, `Consumption Cube`, `Rotting Refuse`) even with `0` free starters in hand because `GHR01` creates Turn-1 `Husks` from extra cards; pitch clunky `A3/A4` (`Ultimate Lifeform`) on the mulligan unless already holding `Slimalgae`/`Beever`!
     - *Even Kingdom:* Keep `LV2` (`Quarry`, `Wealth`, `Crossbowman`, `Militia`) + `LV4` (`Knight`, `Stone Wall`, `Sapper`) + `1` defensive `L0/L1` wall (`Rotting Refuse` / `Palisade`) to guarantee smooth `LV1 -> LV3 -> LV5 -> LV7` double-level turns!
     - *Reanimators / `Zomblight`:* Keep `[Bury enabler + Reanimate target]` (`Tired Mason` + `Zapper`/`Repeater`/`Cadaver`; `Bio Gel` + `Zomblight` + `Mirror`) together!
     - *Sorcerers Spells:* Keep `[Early Front stabilizer/Deconstructor + Conjure/Overload/Mana Battery]`; never keep 5 reactive spells with 0 MP fuel or board presence.
     - *Arena Ramp:* Keep early `Sideline` / `Crowd` generators (`Event Organizer`, `Opening Combatant`, `Tired Combatant`, `Beverage Distributor`) and keep at most `1` `8B–12B` payoff (`Dinosaur`) when `>= 2` Crowd enablers are present!

### Skill 2 — Understanding Your Win Con & "Who's the Beatdown?" (`computeStrategicPosture`)
Compare `myPlan.archetype` & `myClockTurns` against `inferOpponentClock(state, oppId)` (`oppDeclaredLoyalty`, visible board/discard):
- **`BEATDOWN` Posture** *(we are faster than opponent, e.g. `Agro AR3/KG1` or `CN3/SR1` vs `Even Kingdom` at `LV4`)*:
  - Value opponent HP loss higher (`+35%` player-damage weight); ignore harmless `0–1 ATK` enemy value walls unless they Shelter/block lethal or generate game-winning ramp (`Noble`, `Collector`, `Beverage Distributor`); commit buffs (`Strengthen`, `Give Prize`) aggressively before opponent hits their Turn-5 sweep (`Firestorm` / `Implode` / `Dinosaur`).
- **`CONTROL_INEVITABILITY` Posture** *(we out-scale opponent if we reach Turn `5+`, e.g. `Even Kingdom`, `Enshroud + Construct`, `Arena Ramp` vs `Agro AR3/KG1` or `Drone Spam`)*:
  - Value our own HP (`+45%` low-HP survival weight) and clearing enemy ATK/engines (`Collector`, `Pylon`, `Beverage Distributor`) far above `1–2` points of chip face damage! Never skip blocking/trading just to poke opponent from `20 -> 18` HP when our `LV9 Firestorm` / `10/10 Construct` / `8/10 Dinosaur` will win automatically once online.
- **`TWO_TURN_LETHAL_SETUP` Mode:**
  - Compute `myGuaranteedNextTurnBurnAndCombatReach` (unblockable Past-row snipers, `Zapper`/`Wizard`/`Crossbowman`/`Looper`/`Monument`/`Fireball`/`Firestorm` in hand + surviving Front ATK minus enemy blockers). When `oppHp <= twoTurnReach` and `myHp > oppOneTurnLethalReach`, pivot **100% into lethal burn/pressure**!

### Skill 3 — Reading When You Must Pursue Your Only Outs (`detectDesperationAndScoreOuts`)
Detect **`DESPERATION` State** whenever:
- `oppProjectedNextTurnLethal >= myHp` (opponent's surviving board ATK + visible/telegraphed repeatable pings will kill us next turn if unanswered!), OR
- Opponent controls overwhelming unanswered board advantage (`boardEvalDelta < -18` and our hand holds `0` answers to survive 2 turns).

When in **`DESPERATION` State**:
1. **Refuse "Lose-Slower" Passive Lines:** Any end-of-turn state that STILL leaves `oppOnBoardGuaranteedLethal >= myHp` (and we hold no `Reply`-speed fog/counter like `Enshroud (Hand)`, `Counter`, `Barrier`, `Regenerate (Hand)`) receives a massive survival cliff penalty (`-40.0`) so the bot prioritizes lines that *break* lethal (chump-blocking/destroying/exhausting/numb-ing/banishing/sidelining/teleporting the lethal attacker, healing out of range, or playing `Stall`/`Enshroud`)!
2. **Digging for Remaining Deck Outs (`computeDeckOutProbability`):**
   - Inspect `player.deck` (unordered multiset of remaining unseen cards — 100% fair decklist knowledge, never peeking at deck *order*!) to check if live outs still exist in our deck (`Firestorm`, `Implode`, `Enshroud`, `Stall`, `Desperation Dinosaur`, `Jelleagle`, `Ultimate Lifeform`, `Siphon`, `Overload`, `Reboot`, `Destruction Protocol`, `Heal`).
   - When current hand has **zero** answers to next-turn lethal *and* `player.deck` contains outs that we could still afford after drawing, **heavily boost draw/loot/tutor actions FIRST in `Group` phase** (`Conjure`, `Scholar`, `Materialize`, `SRR01` `3 MP -> Draw 1`, `Monument` `G Exh` loot, `Event Organizer`, `Quarry`, `Roaming Researcher`, `Zal Guide`) before spending remaining resources on dead low-impact plays!

### Skill 4 — Whole-Turn Sequencing Planner (`planCurrentTurnSequence`)
Before committing irreversible early-phase actions, enforce clean intra-turn ordering principles:
1. **Information & Draw First:** Fire positive-EV card draw / deck-tutors (`Scholar`, `Conjure`, `Materialize`, `Fledgling Chronite`, `Quarry`, `Event Organizer`, `SRR01` excess-MP draw) *before* choosing discard fodder, converting cards to `MP`/`Husks`/`Crowds`, or filling the last board slot.
2. **Discounts & Multipliers Before Consumers:**
   - Activate/deploy cost reducers (`Wizard` / `Tax Collector` / `Noble` `Pay`, `Zal Mystic` `-1` building cost, `Zal Generator` `-1` spell, `Time Converter`) *before* paying full price for the discounted target!
   - Deploy triggered engines (`Keep`, `Gene Converter`, `Chronite Prism`, `Beverage Distributor`) *before* playing the cards that trigger them (`textless` minions, non-GH cards, cheap spells, `"Tired"` minions)!
3. **Resource Reservation Within the Turn:** If hand holds a Turn-defining bomb that requires `K` resources/discards/slots later in the same `Group` phase (e.g. `4C` `Connected Combatant`, `6C` `Comeback Champ`, `2M 4P` `Zapper`, `LV6` `Keep`), reserve the needed currency/slot instead of spending `2C` on a filler 1-drop first!

### Skill 5 — Multi-Turn Planning: Resource Conservation & Survival Holds (`evaluateMultiTurnHolds`)
Stop spending resources immediately for marginal `+0.5` value when holding them across the turn boundary unlocks a `+8.0` spike or prevents death:
1. **Arena Multi-Turn `Crowd Member` Floating (`ARR01`):**
   - Remember `ARR01`: unused `Cheers` and `Boos` are destroyed at `End` phase, **whereas unexhausted `Crowd Members` in Back survive across turns** AND can be tapped during the opponent's `Reply` window (before unexhausting at our `Start` phase = **double resources on our next turn!**)!
   - Never tap `Crowd Members` on our turn unless those `Cheers`/`Boos` immediately pay for a card play/effect *this turn*! Furthermore, when holding an `8C`/`8B`/`12B` finisher (`Fan Favorite`, `Crowd-Fueled Fighter`, `Desperation Dinosaur`) and `2` turns of floated Crowd procs can reach its cost next turn, **hold `Crowd Members` instead of dumping them into a mediocre `2B`/`3C` filler**!
2. **Holding `Reply`-Speed Interaction & Required Fuel Across Opponent's Turn:**
   - When holding `Enshroud (Hand)` (`OB1`), `SR015 Lockdown (Hand)`, `SR009 Dispel`, `KG003 Counter`, `SR004 Regenerate (Hand)`, or `ZL028 Outlaw` (`R Exh: Discard 1`), **preserve the `1` required hand card / `MP` / unexhausted spell** across `End` phase whenever opponent threatens a big next-turn Combat swing or `L3`/`L4` combo turn!
3. **Machines `Stored Power` Threshold Banking (`MCR01`):**
   - Unstored `Power` vanishes at `Start`, **but `Stored Power` (up to `totalStoreCapacity` on `Collector`/`Battery`/`Zapper`/`Resource Hub`/`Nuclear Plant`) persists into next turn**! Don't burn Stored Power on low-impact non-lethal pings if banking `3–4` Stored Power enables Turn-(N+1) `Zapper` / `Reboot` / `Destruction Protocol` / `Emergency Protocol`!
4. **Kingdom `LV` Progression Hold (`KGR01`):**
   - In `Even Kingdom` / `Kingdom Ramp`, if we haven't triggered `E (Auto)` level-up yet this turn, **hold `1` card with `cardLv >= currentKingdomLv` in hand until `End` phase** for `E (Use): Discard -> +1 LV` rather than pitching that exact `>= LV` card early to a non-essential effect!
5. **Self-Damage Lethal Guard:**
   - Hard-penalize voluntary self-damage (`KG001 Firestorm (Hand)` early self-hit, `CN009 Unwieldy Disciple` `1 DMG`, `RA025 Embalmed King` `E Use` self-damage, or destroying/expiring our own `MC002 Jumpstart` `2 DMG`!) whenever it drops `myHp` into `oppProjectedNextTurnLethal`!
