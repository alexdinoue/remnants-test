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

## Current Baseline (Synced to `main`)
- **Canonical 14 CSV Playtest Decks Only in UI:** Legacy AI Studio starter decks (`createStarterDecks` / `classicStarterDecks`) are removed from `App.tsx`, `PlayLobby.tsx`, `DeckBuilderView.tsx`, `DeckSetupPanel.tsx`, and `RulesHarnessView.tsx` so all deck pickers and templates display strictly the **14 canonical 40-card CSV playtest decks** (`createPlaytestDecks`, including `Full Chronites` and `Full Zal`) plus user custom decks.
- **`Play` Tab (Default):** `PlayLobby.tsx` (Local **Play vs AI** & **Watch AI vs AI** toggle with Bot Lab Generation dropdowns driven by `BOT_BRAIN_OPTIONS` — retiring legacy `heuristic`/`random` bots — plus live Online 1v1 Create/Join/Spectate/Deck Picker/JSON Paste/Ready) → `PlayerMatchView.tsx` (Single-Player POV layout + AI-vs-AI observer playback strip `[Pause/Resume | Step 1 Action | 120ms/380ms/750ms Speed | Reveal/Hide Hands | Undo | Rematch]`, dual-hand click-to-inspect compact strips, per-seat `Bot · Gen-###` badges, sticky Turn/Phase/Reply strip, direct-attack HP pill transformation, collapsible Right Drawer `[Inspector | Log | Zones]`, `Auto-Pass Empty / Hold Priority`, live connection & Rematch vote cues, `Zal + L4: 6-card start` Mulligan badge).
- **`Lab / Harness` Tab:** `RulesHarnessView.tsx` + `DeckSetupPanel.tsx` preserved for 2P Hotseat, Solo vs Bot, and Bot-vs-Bot Spectator Mode — now upgraded with independent **P1 Bot Generation** and **P2 Bot Generation** dropdowns (`BOT_BRAIN_OPTIONS`, defaulting to `DEFAULT_BOT_BRAIN` `'champion'`, resolved via `getResolvedBotLabInstance`), Pause-on-Phase (`S/D/G/C/R/E` + `Every Phase` + `Step 1 Action`), grouped/filterable Action Log, Undo, and Sandbox.
- **Stat Delta Visualizer:** `src/components/statDiff.ts` + `statDiff.test.ts` (green/red/amber stat gain/loss/damage deltas vs. printed/token baselines on tiles & inspector).

## Priority Next Milestones
1. **Board Tile Readability & Hover Tooltips:** Make board cards easier to scan at a glance — either slightly roomier tile layout on `1280×800` / `1440×900` screens and/or a crisp hover tooltip showing full rules text, type, stat deltas, and attached MP/absorbed/banished summaries (still keeping Inspector free of art preview).
2. **Playtest Polish for Live 1v1:**
   - Subtle visual/optional-audio cue when priority or a Reply Window passes to you (so friends don't miss their turn when tabbed out).
   - Clearer visual callouts for triggered effects, combat arrows/flash, and Zone Viewer ergonomics.
   - Smooth responsive layout checks across standard laptop widths (`1280×800`, `1440×900`, `1920×1080`).
3. **Card Art & Card Backs Polish:** Ensure all faction card backs (including Zal) and local art paths render crisply in both local dev and deployed Cloudflare Static Assets.
4. **Deck Builder QoL:** Quick filters, deck-code/JSON copy button aligned with `PlayLobby`'s Paste Deck JSON, and curve/archetype summary.

## Sync & Safety Reminder
- Always run `npm.cmd run check` (`tsc --noEmit`, all tests including `statDiff.test.ts`, and `vite build`) before committing.
- Stage only Track 4 files before committing.
