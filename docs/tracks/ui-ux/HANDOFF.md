# Track 4 Handoff — Player UI, Readability & Visual Polish (`Remnants [4]`)

> **Read first:** `AGENTS.md` and `docs/tracks/README.md`.

## Scope & File Ownership
- **Write scope (exclusive):**
  - `src/components/**` (`PlayerMatchView.tsx`, `PlayLobby.tsx`, `BoardCardTile.tsx`, `HandZone.tsx`, `InlineCardDrawer.tsx`, `FactionEffectsPanel.tsx`, `RulesHarnessView.tsx`, `DeckSetupPanel.tsx`, `DeckBuilderView.tsx`, `TopBar.tsx`, `statDiff.ts`, etc.)
  - `src/App.tsx`, `src/index.css`, `index.html`
  - `public/**` (card art, sleeves, faction icons, audio cues)
  - `docs/tracks/ui-ux/HANDOFF.md`
- **Do NOT edit:** `src/engine/**`, `src/sim/**`, `worker/**`, `src/data/**`. (If you need a new field on `MatchController` or `projection.ts`, coordinate a tiny contract handoff with Track 2.)

## Hard Designer UI Preferences (NEVER Violate)
1. **NO card art preview or lightbox in `InlineCardDrawer.tsx`:** Keep the card inspector strictly text/stats/deltas/abilities/attachments focused.
2. **Strict Outside-In Board Row Order:**
   - Viewer (Bottom): **`Non-Slot Front > Front > Back > Non-Slot Back`**
   - Opponent (Top): **`Non-Slot Back > Back > Front > Non-Slot Front`**
   - Never place Non-Slot Back in front of slotted Back.
3. **Always Display Card Type & Non-Obscured Stats:** Every card surface (board tile, hand, inspector) must clearly show card type + Unique + faction/loyalty, and targeting badges (`Attack Target`, `Attach MP`) must NEVER cover ATK/HP/DUR stats.
4. **Public-Knowledge Cardbacks & Tokens:** Respect `src/engine/projection.ts` (`isHiddenCard`) — flipped cardbacks, MP cards, and hand/board tokens display their public original face; only normal unrevealed opponent hand cards and redacted deck cards show `/cards/SLEEVE.svg`.

## Current Baseline (Synced to `main` @ `cad4b64`)
- **`Play` Tab (Default):** `PlayLobby.tsx` (Solo vs. Bot + live Online 1v1 Create/Join/Spectate/Deck Picker/JSON Paste/Ready) → `PlayerMatchView.tsx` (Single-Player POV layout, sticky Turn/Phase/Reply strip, direct-attack HP pill transformation, collapsible Right Drawer `[Inspector | Log | Zones]`, `Auto-Pass Empty / Hold Priority`, live connection & Rematch vote cues, `Zal + L4: 6-card start` Mulligan badge).
- **`Lab / Harness` Tab:** `RulesHarnessView.tsx` preserved for 2P Hotseat, Bot-vs-Bot Spectator Mode, Pause-on-Phase (`S/D/G/C/R/E` + `Every Phase` + `Step 1 Action`), grouped/filterable Action Log, Undo, and Sandbox.
- **Stat Delta Visualizer:** `src/components/statDiff.ts` + `statDiff.test.ts` (green/red/amber stat gain/loss/damage deltas vs. printed/token baselines on tiles & inspector).

## Priority Next Milestones
1. **Board Tile Readability & Hover Tooltips:** Make board cards easier to scan at a glance — either slightly roomier tile layout on `1280×800` / `1440×900` screens and/or a crisp hover tooltip showing full rules text, type, stat deltas, and attached MP/absorbed/banished summaries (still keeping Inspector free of art preview).
2. **`Lab / Harness` Bot Selector Upgrade:** Add `Hybrid` and `Champion` (and later Track 1's difficulty profiles / generation picks) to `DeckSetupPanel.tsx` so the user can watch `Hybrid vs Heuristic` or `Champion vs Hybrid` in Bot-vs-Bot Spectator Mode!
3. **Playtest Polish for Live 1v1:**
   - Subtle visual/optional-audio cue when priority or a Reply Window passes to you (so friends don't miss their turn when tabbed out).
   - Clearer visual callouts for triggered effects, combat arrows/flash, and Zone Viewer ergonomics.
   - Smooth responsive layout checks across standard laptop widths (`1280×800`, `1440×900`, `1920×1080`).
4. **Card Art & Card Backs Polish:** Ensure all faction card backs (including Zal) and local art paths render crisply in both local dev and deployed Cloudflare Static Assets.
5. **Deck Builder QoL:** Quick filters, deck-code/JSON copy button aligned with `PlayLobby`'s Paste Deck JSON, and curve/archetype summary.

## Sync & Safety Reminder
- Always run `npm.cmd run check` (`tsc --noEmit`, all tests including `statDiff.test.ts`, and `vite build`) before committing.
- Stage only Track 4 files before committing.
