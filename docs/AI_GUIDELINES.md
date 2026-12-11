# Remnants TCG — Designer AI Guidelines & Strategic Playbook

> Canonical strategic guidance authored by the game designer for `hybridBot`, future Generational Bot Lab managers, dead-end telemetry detectors, and tactical evaluation features.
>
> **Core Principle:** Remnants is a **mixed-faction, matchup-dependent** game. Do NOT treat a deck as a rigid mono-faction script—infer the deck's **Macro Archetype** and **Loyalty Role** from its decklist + declared Loyalty + opponent's Loyalty, and avoid brittle hard bans that could accidentally block legitimate corner-case plays.

---

## 1. Macro Deck Archetypes ("Who's the Beatdown?")

Every deck's decisions (Mulligan, HP spending, Reply timing, Face vs. Board) depend on **its own archetype relative to the opponent's archetype**:

| Archetype | Target Win Window | Game Plan |
|---|---|---|
| **Blitz Agro** | Turn 1–3 | Maximum low-cost pressure & board control with efficient early fighters. |
| **Agro / Midrange** | Turn 4–5 | Constant minion pressure with superior mid-turn value trades. |
| **Ping** | Variable (fast or control-paired) | Deal direct player damage without relying on board combat (e.g., Archer, Drone Cannon); pairs well with control or board-overwhelm. |
| **Scaler** | Turn 5+ | Stall or disrupt opponent development while ramping/scaling into a decisive high-impact card or combo. |
| **Gimmick** | Turn 10+ (often) | Anti-meta counter or alternate win condition (e.g., hand/deck destruction); plays like a slower Scaler. |

### Mixed-Faction Philosophy
- Mixing factions is **not** "Faction A plays early, Faction B plays late." It is about **card/rule synergy** that reinforces a shared strategy (e.g., Kingdom + Arena combining the best early agro minions while gaining the 2 extra Front slots Arena alone lacks, or splashing 1–2 high-impact cards/rules when the deck can afford giving up L3/L4 payoffs).
- Common strong splits: **`L4 / L0`** and **`L2 / L2`** (with some strong **`L3 / L1`** builds). Most factions reach their signature identity at **`L3–L4`** and behave very differently at **`L2` or lower**.
- Watch for structural anti-synergies (e.g., Sorcerers L3 turning Discard into MP conflicts with Reanimators wanting Discard depth; Sorcerers struggles in general hybrid shells; Arena gets constrained to 1 Arena Front card at lower Loyalty; Machines can be resource-expensive without cohesive support).

---

## 2. Universal Matchup-Dependent Fundamentals

1. **Mulligan (Matchup-Driven):**
   - **Slow vs. Fast:** Keep stall tools and early blockers.
   - **Fast deck:** Maximize early threats and turn 1–2 curve.
   - **Slow vs. Slow:** Maximize ramp, engines, and late-game value cards.
2. **HP as a Resource vs. Survival:**
   - Slower decks should willingly spend HP or take early hits **if** the opponent is unlikely to run direct "Ping" damage (e.g., Archer, Drone Cannon) **or** the deck has reliable player healing.
   - No strict unconditional survival switch, but rough danger baseline: **≤ 6 HP with an empty Front** or **≤ 2 HP with plenty of Front** (tighter if opponent is a Ping deck).
3. **Board & Loss-Condition Discipline:**
   - **Hard Priority:** Never cause an instant loss by fulfilling—or allowing the opponent to fulfill—**Altar of Desire**'s win/loss condition.
   - **Board Preservation:** Almost everything else is conditional, but clearing/sacrificing your own board (even as Reanimators) is generally bad because board presence is usually worth more. Rare valid exceptions: opening space/resources for an immediate bigger payoff or critical ramp **when doing so will not get you killed soon**.
4. **Reply Chain Timing:**
   - **Under threat from a faster opponent:** Do not greed—use Replies immediately unless holding specifically for an even stronger known threat.
   - **Otherwise:** Greed Replies to save a high-value friendly card or stop the opponent's strongest known threat.
5. **Combat Targeting (Face vs. Board):**
   - **Ping deck:** Push face as often as possible unless the opponent is reliably out-healing the burn.
   - **Non-Ping deck:** Go face when **faster than the opponent**, especially when they have few blockers or are low on HP; otherwise fight for board control.

---

## 3. Faction Guidelines (Splash vs. Core)

### Kingdom
- **Splash (`L0–L2`):** Free/efficient bodies and curve support.
- **Core (`L3–L4`):** Ramp or maximize card draw. Prioritize **Quarry** when ramping and **Wealth** when greeding/not ramping.
- **Early Priority (T1–T3):** Mulligan and sequence to guarantee leveling up every turn for the first 3 turns. Plan explicitly around **"Even Kingdom"** (leveling at both `S` and `E`).
- **Key Mistakes to Avoid:**
  - Failing to set up consistent Turn 1–3 level-ups.
  - **Triggering Kingdom L2 `S (Use)` when you cannot also level up at `E` that same turn.**

### Sorcerers
- **Splash (`L0–L2`):** Only for a strong combo piece, or if the deck can reliably generate MP to pay for a specific payoff spell/minion.
- **Core (`L3–L4` — usually L4):** Outscale the opponent through card draw and MP engines *without* converting your entire hand into dead MP.
- **Early Priority (T1–T3):** Greed as hard as survival allows; maximize card draw early (tutoring cheat-MP / draw engines like Mana Battery or Overload) even at HP cost.
- **Key Mistakes to Avoid:**
  - Overcommitting to the board while skipping card draw when you could safely draw.
  - Ignoring lines that grow next turn's MP—including converting a spent/damaged blocker into MP before it dies if that MP funds a real play or **another card draw**.
  - **Dead-End Loop:** Endlessly cycling `Reconstitute` without developing an engine or net card advantage.

### Arena
- **Splash (`L0–L2`):** High-efficiency low-cost minions or combo pieces, *provided* the deck has a real plan to pay their Cheer/Boo costs.
- **Core (`L3–L4` — ideally ≥ L3):** Either rush/tempo the opponent down OR play an **ebb-and-flow combo rhythm**—tapping Crowd Members during the opponent's turn to bank Cheers/Boos and doubling up on your own turn for a massive swing.
- **Early Priority (T1–T3):** Build Crowd Members as fast as possible (exception: **Blitz Agro** usually wants only **1–3 Crowd Members total**).
- **Key Mistakes to Avoid:**
  - Failing to make enough Crowd Members in non-Blitz builds.
  - Running out of card draw, OR over-drawing without resources/board slots to actually play the cards.
  - Misjudging **Sideline from Front vs. Sideline from Hand vs. Headline from Crowd Members**.

### Chronites
- **Splash (`L0–L2`):** Tricky; only worthwhile with a specific combo in mind.
- **Core (`L3–L4`):** Flood the board and leverage stat manipulation or endless **Herald** engines.
- **Early Priority (T1–T3):** Secure **card draw** early and establish a stat engine (e.g., Chronite Commander), Herald engine, or draw engine—if your board is wiped while your hand is empty, you lose.
- **Key Mistakes to Avoid:**
  - Ignoring upcoming **Age / Revert DUR timers**, causing avoidable multi-card self-destructions into full rows when an open slot or line was available.

### Reanimators
- **Splash (`L0–L2`):** Rarely strong outside specific combos.
- **Core (`L3–L4`):** Build an engine that refills the board every turn or provides flexible toolbox tech answers while grinding the opponent down. Fragile if your setup engine gets destroyed after over-committing; nearly unstoppable once you cleanly fill a full board even once.
- **Early Priority (T1–T3):** Farm **Bury → Living draw** procs and grow Discard depth quickly without burning key engine/Reanimate pieces early.
- **Key Mistakes to Avoid:**
  - Wasting core engine buildings or Reanimate cards/effects early.
  - Failing to maximize free draw by Burying **Living** cards on your own turn.
  - Failing to Bury **"can't be played from hand"** cards to Reanimate them.
  - Ignoring **Return** effects to recover key cards.
  - Letting the deck run dry and triggering a **forced reshuffle** that resets Discard count at a bad time.

### Machines
- **Splash (`L0–L2`):** Niche options; hard to make consistent.
- **Core (`L3–L4`):** Build a large army fast and hold momentum—win via **Drone swarm combos** or by using Drones to ramp a massive economy for finishers. Very vulnerable if all Drones die; a full board wipe is usually fatal.
- **Early Priority (T1–T3):** Aggressively mulligan for and prioritize **Jumpstart**, **Collector**, **Repair Spire**, and any **Drone producers**.
- **Key Mistakes to Avoid:**
  - **Dead-End Anti-Pattern:** Hoarding **Material** turn after turn without a spender—especially ending turns with rising Material, little/no board, and **discarding to hand size at End phase** instead of making Drones with faction triggers.
  - Misusing **Initialize** instead of leveraging it to accelerate early scaling.

### Gene Hunters
- **Splash (`L0–L2`):** Strong splash in almost any deck (even at L0) for combos, cheap blockers, and **Husk** generation.
- **Core (`L3–L4`):** Build around 1–2 central combo pieces—either an unkillable mega-minion that ends the game in 2–3 turns OR a shifting Absorb/Consume engine that continuously draws cards and creates Husks.
- **Early Priority (T1–T3):** Maximize card draw and **protect draw engines**; don't go all-in on a tall minion unless you can replace it or it can survive destruction/bounce.
- **Key Mistakes to Avoid:**
  - Blindly Absorbing just because it's legal instead of planning *why*.
  - Misplacing **`Any`-row cards** (put fragile draw/utility engines in **Back**; put chump Husks and tanking mega-minions in **Front**).
  - Misjudging **Consume face-up vs. Consume Husk**, and greeding face-up Absorbs into destruction instead of setting up **Husk pop-outs** on death.

### Zal
- **Splash (`L0+`):** Splashable into any deck that can afford the scaling **Tax** cost when Zal fills a specific utility gap.
- **Core (Pure Zal or Gimmick Core):** Usually pure Zal (or a tight utility core); build a draw engine first, then transition into locking out and controlling the opponent.
- **Early Priority (T1–T3):** Assemble combo pieces, keep cards flowing, and survive while stabilizing resources/engines.
- **Key Mistakes to Avoid:**
  - Misusing combo pieces early or spending control/removal on low-impact targets instead of key opponent threats.

---

## 4. Telemetry "Dead-End" Detectors (Preferred Over Brittle Micro-Bans)

Rather than hard-banning individual micro-plays (which risks blocking valid corner-case lines), the Generational Bot Lab should track and flag **strategic dead-end metrics** across simulated games so managers and evolutionary fitness can penalize pathological bot behavior directly:

1. **Sorcerers Cycle Loop:** Repeatedly casting/cycling recursion spells (e.g., `Reconstitute`) across consecutive turns with zero net board/draw/engine progress.
2. **Machines Material Hoard / Hand-Cap Bleed:** Ending multiple consecutive turns with rising unused Material (e.g., ≥ 5–6 Material) while maintaining an empty/thin board and/or discarding cards to End-phase hand cap instead of producing Drones.
3. **Kingdom Orphan `S (Use)`:** Paying Kingdom L2 `S (Use)` (skipping Draw + Combat) on a turn where the bot fails to also level up at `E`.
4. **Reanimators Self-Reshuffle Reset:** Decking out and reshuffling away a high Discard pile mid-game while holding/needing Discard-threshold payoffs.
5. **Chronites Avoidable Full-Row Age Wipe:** Losing multiple cards to full-row Age/Revert destruction when open slots or alternative lines existed.
6. **Altar of Desire Self-Loss:** Triggering or failing to block an avoidable Altar of Desire instant loss.
7. **Self-Board Clear Without Payoff:** Destroying/burying own board engine cards resulting in a lower board+card position 1–2 turns later.
