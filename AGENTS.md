---
description: Core architecture, rules guardrails, and dev workflow for the Remnants TCG rules engine and simulator.
---

# Remnants Project Rules

## Architecture & Engine Guardrails
1. **Zero card IDs in core engine files:** Never reference card IDs (`KG###`, `SR###`, `AR###`, `MC###`, `RA###`, `CN###`, `GH###`, `ZL###`) in `src/engine/*.ts` (including comments). All card-specific scripts and hooks live exclusively under `src/engine/cards/<faction>.ts` and are merged into `CARD_EFFECT_REGISTRY` in `src/engine/cards/index.ts`.
2. **Owner vs. Controller (GA #7 / GA #14):**
   - `CardDefinition.originalOwner` / `BoardCardInstance.owner` is the player who started the game with the physical card (never changes; determines which Discard/Oblivion/Deck it returns to).
   - `BoardCardInstance.controller` is the player currently controlling the card on their field (updates on steal/control transfer via `transferBoardCardControl`).
3. **Dynamic Faction Rules & LR0 (`src/engine/factionAccess.ts`):**
   - Always check faction rule eligibility via `hasFactionAccess(player, faction, minTier, ruleId?)` or `getEffectiveFactionTier(player, faction)` — never raw `player.loyalty.X > 0` for LR0 rules.
   - LR0 faction rules unlock dynamically mid-game whenever a player holds/controls any card or resource component of that faction.
   - LR0 cards (`loyaltyLevel === 0`) are legal in any deck even with 0 declared Loyalty in that faction.
4. **Keep core types extensible:** Do not add card-named fields to `BoardCardInstance` or `PlayerState`. Use `BoardCardInstance.customCounters` / `customFlags`, `CardDefinition.faceState`, and generic hooks on `CardHooks`.
5. **Determinism & Fast-Sim:** Never use `Math.random()` or `Date.now()` inside `src/engine/` or `src/sim/`. Use the seeded Mulberry32 PRNG (`nextRandomFloat` / `shuffleCards`). Preserve `state.fastSim` support.
6. **Canonical rules source:** `src/data/raw/seedTabs.json` holds the 17 Remnants spreadsheet tabs (270 playable cards + 16 Rules cards). Playtested competitive decks live in `data/playtest-decks.csv` → `src/data/raw/playtestDecks.json`.

## Verification & Local Commands (Windows PowerShell)
- On this machine, PowerShell execution policy may block `npm.ps1`; use `npm.cmd` and `npx.cmd` in terminal commands.
- **Required verification gate before finishing any task:**
  ```powershell
  npm.cmd run check
  ```
  (`npm run check` runs strict `tsc --noEmit`, all `src/**/*.test.ts` via `tsx --test`, and `vite build`.)
- **Run headless simulations:**
  ```powershell
  npm.cmd run sim -- --list-decks
  npm.cmd run sim -- --games 100 --p1 playtest-arena-ramp --p2 playtest-even-kingdom --bot heuristic
  npm.cmd run sim -- --matrix --games 60 --bot heuristic
  ```
- **Re-import playtest decks after editing `data/playtest-decks.csv`:**
  ```powershell
  npm.cmd run import-decks
  ```

## Current Faction Implementation Status
- **Complete (8/8 factions, all 270 playable cards + tests + sim):** Kingdom, Sorcerers, Arena, Chronites (60 Past/Future rows), Reanimators, Machines, Gene Hunters, Zal
- **All 12 playtest decks & 9 starter decks:** 100% scripted and verified under `npm.cmd run check` and `sim --matrix`.
