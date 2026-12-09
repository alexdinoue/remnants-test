# Remnants Canonical Rulings & Card Errata Log

This document records confirmed canonical rulings and card-wording errata agreed upon during implementation and playtesting. When `src/data/raw/seedTabs.json` and older spreadsheet exports differ, this document plus `src/data/raw/seedTabs.json` serve as the repository canon.

## Confirmed Card Wordings & Errata

1. **`KG001` Firestorm (Optional Spell Destruction)**
   - **Canon wording:** `E (Exh): Target up to 3 cards to deal 3, 2, then 1 damage to, then you may target a different card of type spell and destroy it. Deal 1 DMG to a target for each card destroyed by this card this turn`
   - **Ruling:** Targeting a different Spell to destroy is **optional** (`you may`), matching `seedTabs.json` and `src/engine/verticalSlice.test.ts`.

2. **`RA002` Master Animator (Cannot Bounce Self)**
   - **Canon wording:** `R (Use): Return 2 other cards on your side of the field to your hand to Reanimate a card with HP less than or equal the sum of their HP`
   - **Ruling:** Following the earlier change from `(Exh)` to `(Use)`, Master Animator requires **2 other** unlocked cards on your side of the field and cannot return itself.

## Core Faction Clarifications

- **Reanimators (`RAR01` / `RAR02`):**
  - `2 + floor(discard / 8)` is the per-turn cap on playing Reanimators cards **from your hand** (cards in Discard are NOT passively playable as a second hand).
  - Playing cards from Discard happens only via **Reanimate** effects (pick a card from Discard, pay its cost unless "for free", and immediately play it onto the field) or explicit `(Dis)` abilities.
