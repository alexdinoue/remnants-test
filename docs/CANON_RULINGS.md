# Remnants Canonical Rulings & Card Errata Log

This document records confirmed canonical rulings and card-wording errata agreed upon during implementation and playtesting. When `src/data/raw/seedTabs.json` and older spreadsheet exports differ, this document plus `src/data/raw/seedTabs.json` serve as the repository canon.

---

## Core Faction & General Clarifications

- **Public vs. Hidden Knowledge (Cardbacks, MP & Tokens):**
  - Any card flipped over into a cardback (MP, Crowd Member, Drone, Husk, Clown, Void, Purity) becomes **public knowledge** — both its cardback/token state AND its original face are public until it reverts and returns to a hand or enters a deck.
  - MP cards and their backsides are always public knowledge (in hand, on board, in discard, or in orphans), and tokens' original faces remain public even while in a hand (e.g., Husks created in hand).
- **Reanimators (`RAR01` / `RAR02`):**
  - `2 + floor(discard / 8)` is the per-turn cap on playing Reanimators cards **from your hand** (cards in Discard are NOT passively playable as a second hand).
  - Playing cards from Discard happens only via **Reanimate** effects (pick a card from Discard, pay its cost unless "for free", and immediately play it onto the field) or explicit `(Dis)` abilities.
  - **Bury vs. Generic Discard/Destroy (`#14`):** The Reanimators Bury faction rules (`Living` draw, L3 theft, `Bury` hooks) apply strictly to explicit **Bury** effects/costs — never generic non-Reanimator discard or destroy effects.
- **Sorcerers (`SRR01` / `SRR02` & Clarification #8):**
  - **Mana Battery HP Substitution (`#4`):** `SR003` Mana Battery's HP may substitute for spending/Draining MP costs when **playing a card**, **Draining MP on cards**, and paying the **Sorcerers faction rule (`3 MP → Draw 1`)**. It does **not** substitute for attaching MP to a Sorcerer card.
  - **Orphaned MP Timing (`#5`):** Discarded MP enters the Discard pile immediately; orphaned MP stays in the Orphan zone until the End phase cleanup step (Step 31).
- **Arena (`ARR01` / `ARR02`):**
  - **Destroying Crowd Members (`#8`):** Crowd Members are Arena minions. Destroying a Crowd Member awards `+1 Cheer` (to opponent) / `+1 Boo` (to owner) at L0/L1; non-destruction removals only award Cheer/Boo at L2+.
  - **Headlining Crowd Members (`#22`):** Headlined Crowd Members are treated as played and **their full play cost must be paid** (LV/MP/M/P/C/B/CN/Tax/Bury/Absorb/Obliterate) unless the effect explicitly states `"for free"` (e.g. `AR005` Fan Favorite).
- **Machines (`MCR01`):**
  - **Store Power Transfer Timing (`#11`):** Moving Power into/out of Store cards is restricted strictly to Store enter/leave and Power-creation moments (not freely at arbitrary points during a turn).
- **Gene Hunters (`GHR01`):**
  - **Creating a Husk (`#20`):** `G/R (Use): Create 1 Husk from any card in your hand (flip it around)` flips the card into a Husk **in your hand only** (it does not force you to play it immediately and does not require an open board slot; playing it from hand is a fresh action).
- **Zal (`ZLR01` / `ZLR02`):**
  - **Zal Is Not a Faction (`#21`):** Zal is a non-faction that all factions can use without Loyalty conflicts (though it must still be declared pre-game). Consequently, Zal cards do **not** satisfy `"of a different faction"` checks (e.g. `GH017` Gene Vault, `GH025` Crazed Repurposer) and do not count toward declared-faction totals.
- **Banish Return (`GenKeywords #17`):**
  - Banished cards returning to the field return to **any open unlocked slot in their original row** (trying their exact previous slot index first, then falling back to the first open unlocked slot in that row; they are only orphaned if no open unlocked slot exists anywhere in their original row).
  - Non-slot cards (Drones, Crowd Members, Arena Back cards, etc.) return cleanly to their row's non-slot zone instead of being orphaned or consuming regular slots.
- **Effect-Initiated Battles (`AR025` Opening Combatant, Noble Redirect, etc.):**
  - Effect-initiated battles are legal outside the Combat (`C`) phase (e.g. during Group `G` or Regroup `R`) and ignore entry exhaustion (while still enforcing battle-blocking auras, slot locks, Shelter, Front-row protection, ATK/HP legality, and the Turn-1 direct player attack rule).
  - `AR025` Opening Combatant only attacks its own controller when no legal targetable card exists on the field.

---

## Confirmed Card Wordings & Errata

1. **`KG001` Firestorm (Optional Spell Destruction & Distinct Targets — `#2`)**
   - **Canon wording:** `E (Exh): Target up to 3 cards to deal 3, 2, then 1 damage to, then you may target a different card of type spell and destroy it. Deal 1 DMG to a target for each card destroyed by this card this turn`
   - **Rulings:**
     - Targeting a different Spell to destroy is **optional** (`you may`).
     - If you choose more than one target across the 3 DMG, 2 DMG, 1 DMG, and optional Spell destroy steps, **all chosen targets must be different**.
     - The **final 1 DMG per destroyed card** can target **any legal target with HP** (including a previously targeted card OR a player), except when played via Firestorm's `(Hand): Pay 2` ability where you must target yourself and then destroy Firestorm.

2. **`KG017` Mercenary (0-HP Survival Middle Ground — `#1`)**
   - **Ruling:** When Mercenary pays 2 LV to prevent leaving the field after dropping to `0 HP` (or below), its HP is reset to **`1 HP`**. Non-destroy removals (such as Obliterate) still allow its save.

3. **`SR025` Overload `E (Obl)` (`#3`)**
   - **Ruling:** `"Obliterate 1 from the top of your deck and your discard"` always obliterates the **top** card of your Discard (not a player-chosen card).

4. **`AR004` Tag Partner (`#10`)**
   - **Ruling:** Triggers automatically (`C (Auto)`) when Tag Partner attacks and its Reply Opportunity finishes, giving the player an optional `(Use)` choice to Headline 1 Back card as the new attacker against the chosen target and Sideline Tag Partner (or skip and keep attacking with Tag Partner).

5. **`AR005` Fan Favorite & `AR006` Encore Chant (`#9`)**
   - **Ruling:** `"Headline 1"` / `"Sideline 1"` on card effects like `AR005` and `AR006` may target **any** player's Back/Front cards (not restricted to your own field).

6. **`AR018` Tired Combatant (`#7`)**
   - **Ruling:** Cards enter the field first, then `(Play)` triggers. Even at Arena L0/L1 where minions enter exhausted, `AR018`'s `(Play): Exhaust this card` still triggers its `"Draw a card when this card is exhausted"` effect.

7. **`AR024` Confident Combatant (`#6`)**
   - **Ruling:** The `+2 ATK` gained when attacking a card chosen by the opponent lasts **for that battle only**.

8. **`CN008` Sentinel (`#12`)**
   - **Updated canon wording:** `C (Auto): While this card has 1 or more DUR, it takes damage to its DUR instead of its HP. Any damage still remaining after this card reaches 0 DUR will instead be dealt to its HP.`
   - **Ruling:** Absorbs damage down to `0 DUR`, overflows any remainder to HP, and waits for the normal End/Draw 0-DUR check to Age/Revert (if still on the field with >0 HP).

9. **`CN038` Chronite Commander (`#13`)**
   - **Updated canon wording:** `R (Use): Herald any card from your discard with HP to the field for free. Set that card's ATK and HP to 1.`
   - **Ruling:** Setting stats does not create an HP stat where none existed; only cards in Discard with an HP stat are legal targets.

10. **`RA002` Master Animator (Cannot Bounce Self)**
    - **Canon wording:** `R (Use): Return 2 other cards on your side of the field to your hand to Reanimate a card with HP less than or equal the sum of their HP`
    - **Ruling:** Following the change from `(Exh)` to `(Use)`, Master Animator requires **2 other** unlocked cards on your side of the field and cannot return itself.

11. **`RA005` Immortal Mausoleum (`#15`)**
    - **Ruling:** `"the first time it Buries a living card each turn"` refers to **Immortal Mausoleum itself** burying a Living card (e.g. via its `(Play)` or `R (Use)`), not generic Buries performed by its controller from other sources.

12. **`RA029` Final Resting Place (`#16`)**
    - **Ruling:** Returns the banished card to its owner's **hand** if Final Resting Place is **destroyed**. If Final Resting Place leaves the field by any **non-destroy** means (Obliterate, Bury, bounce, etc.), it follows the default Banish rule (`General Keywords #17`), returning the banished card to its original location (original field slot or original Discard; orphaned if its original field slot cannot be returned to).

13. **`GH013` Gene Converter (`#19`)**
    - **Updated canon wording (Gene):** `Gene (Auto): Each time you play an opponent-owned card, gain 2 HP.`
    - **Ruling:** Triggers only on **opponent-owned** cards (not your own Husks, Drones, or Crowd Members).

14. **`GH017` Gene Vault & `GH025` Crazed Repurposer (`#21`)**
    - **Ruling:** `"of a different faction than this card"` excludes Zal cards because Zal is not a faction.

15. **`ZL003` Experiment: Purity (`#17`)**
    - **Ruling:** `"You are now L0 to all factions"` **adds L0 access to undeclared factions** while **keeping your declared Loyalty intact** (does not overwrite declared L1–L4 Loyalty down to L0).

16. **`ZL009` Zal Sympathizer (`#18`)**
    - **Ruling:** `X` is the number of declared (non-Zal) factions (up to 3), granting `+X ATK` total on `(Play)`.

17. **`ZL015` Zal Cell**
    - **Ruling:** Zal Cell is **not** capped at 1 banished minion — if it is unexhausted multiple times, it may banish multiple minions, and **all** banished cards underneath it return at the start of the Zal Cell controller's next turn.

---

## Planned Reworks / Balance Backlog

- **`SR015` Lockdown:** Flagged for future rework (underpowered card + moving away from exact slot-number targeting like `#1` vs `#3`).
