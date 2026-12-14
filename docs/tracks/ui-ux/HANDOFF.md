# Track 4 Handoff — Player UI, Readability & Visual Polish (`Remnants [4]`)

> **Read first:** `AGENTS.md` and `docs/tracks/README.md`.

## Scope & File Ownership
- **Write scope (exclusive):**
  - `src/components/**` (`PlayerMatchView.tsx`, `PlayLobby.tsx`, `BoardCardTile.tsx`, `HandZone.tsx`, `InlineCardDrawer.tsx`, `FactionEffectsPanel.tsx`, `RulesHarnessView.tsx`, `DeckSetupPanel.tsx`, `DeckBuilderView.tsx`, `DeckSelectorPicker.tsx`, `deckCatalogFilter.ts`, `CodexRulesView.tsx`, `CatalogCardTile.tsx`, `RemnantsCard.tsx`, `CardStudioView.tsx`, `MatchCardHoverPreview.tsx`, `cardVisualConfig.ts`, `cardPngExporter.ts`, `devAccess.ts`, `TopBar.tsx`, `deckShare.ts`, `statDiff.ts`, etc.)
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

## Current Baseline
- **Dec 14 Online 1v1 Playtest Readiness Sprint (`App.tsx`, `TopBar.tsx`, `PlayLobby.tsx`, `PlaytestUnlockModal.tsx`, `PlayerMatchView.tsx`, `DeckBuilderView.tsx`, `DeckSelectorPicker.tsx`, `CodexRulesView.tsx`, `deckShare.ts`, `releaseConfig.ts`):**
  - **Two-Ring Format Gating (`wave1` vs `full`):** Public visitors default to `Wave 1: The Hub Reopens (Kingdom · Sorcerers · Arena)` (`90` cards, `19` Wave-1 legal playtest decks, recommended Wave-1 starters). `TopBar.tsx` and `PlaytestUnlockModal.tsx` provide host passcode unlock (`POST /api/playtest/verify`) + 1-click format switching (`Wave 1 Beta` ↔ `Full Playtest`).
  - **Private Invite-Only Full-Set Rooms & `?room=CODE&invite=TOKEN`:** Unlocked hosts can create server-verified `Full Set 1 (Invite-Only)` or open `Wave 1 Public Beta` rooms in `PlayLobby.tsx`; `Copy Private Invite Link` embeds `&invite=TOKEN`, and invited friends auto-unlock all 8 factions in their browser upon joining.
  - **Cookie + `localStorage` Dual Persistence (`playtestPreferences.ts`):** Remembers display name, selected P1/P2 decks, preferred lobby mode, Bot Lab generations, first-player choice, Hold Priority/Full Control, bot step speed, and playtest unlock state across sessions without login.
  - **Offline `alexinoue.com/remnants/deck-builder/` Importer & Post-Game Deck Swap:** Inline URL/code/text/JSON importer in both Solo and Online Room lobbies (with `ZL003` bare URL 0-Loyalty support in `deckShare.ts`, live `2/2` Leading tie-break swap, and automatic saving into `My Decks`), plus a **`Change Decks (Room Lobby)`** button next to `Rematch` on `PlayerMatchView.tsx`'s `GAME_OVER` banner (`controller.onReturnToLobby`).
  - **Wave 1 Lore Codex & Release Config (`releaseConfig.ts`, `CodexRulesView.tsx`):** Added `World & Lore` tab (*The Remnants of Zal*, *Laws of the Realms*, *Invasion Mode*), Wave-1 Faction Dossiers (`Kingdom`, `Sorcerers`, `Arena`), and configurable `DISCORD_INVITE_URL`, `YOUTUBE_CHANNEL_URL`, `SUPPORTER_URL` constants.
- **Dec 13 Canonical Rulings UI Alignment (`PlayerMatchView.tsx`, `RulesHarnessView.tsx`, `HandZone.tsx`, `BoardCardTile.tsx`, `InlineCardDrawer.tsx`, `EffectPromptPanel.tsx`):**
  - Orphans zone labels & tooltips updated across `PlayerMatchView.tsx`, `RulesHarnessView.tsx`, and `HandZone.tsx` (`Orphans (... — destroyed at End)` / `Orphaned non-MP inactive cards set aside until destroyed at End phase Step 31`).
  - Unattached slot-occupying inactive cards (e.g. dormant `0/2` Immortal Construct) explicitly surface `Inactive · No Block` on Front `BoardCardTile.tsx` tiles/tooltips and a clear status callout in `InlineCardDrawer.tsx` (`Occupies slot & can be targeted, buffed, attacked, and destroyed, but card effects are off and it cannot attack, activate abilities, or block Front`, strictly preserving zero art preview in `InlineCardDrawer.tsx`).
  - Active No-HP Front cards (`HP: —`, e.g. Zal Monument / Zal Monolith) surface `· No Block` on Front `BoardCardTile.tsx` tiles and `No HP — Does not block Front attacks` in `InlineCardDrawer.tsx`.
  - `EffectPromptPanel.tsx` displays a single-pass batch helper note on `0-DUR Chronites Flip Order` prompts.
- **Scalable 50+ Deck Selector Palette (`DeckSelectorPicker.tsx` + `deckCatalogFilter.ts`):**
  - Replaces long plain `<select>` dropdowns across `PlayLobby.tsx` (Solo vs Bot, Watch AI vs AI, and Online 1v1 seats), `DeckBuilderView.tsx` (Official & Saved Deck switcher), and `DeckSetupPanel.tsx` (`Lab / Harness` P1 & P2 seats).
  - Supports instant multi-term search, Archetype category filter pills (`All Decks`, `My Custom`, `Original 15`, `Pure L4`, `Hybrids`, `Zal / Void`, `Wacky / Rogue`), Faction filter pills (`KG`, `SR`, `MC`, `RA`, `AR`, `GH`, `CN`, `Zal`), 1-click `Random` within active filters, color-coded Loyalty & `Zal (T=#)` / `Void / Purity (ZL003)` badges, strategy previews, and `allowVoidCards` validation support for intentional Zal Void Card decks.
- **Live Classic Card Renderer (`RemnantsCard.tsx`), Local/Admin `CardStudioView.tsx` & In-Match Hover Card Previews:**
  - `RemnantsCard.tsx` + `cardVisualConfig.ts` + `cardPngExporter.ts` composite all 293 canonical rows live over the raw background illustrations in `/public/cards` and Loyalty crests in `/public/faction-icons`, faithfully reproducing all 6 Affinity Publisher 2 Classic layouts (`Text`, `Textless`, `Rules` with inline `[L1]`–`[L4]` Loyalty crest icons & tab-indented `Keywords`, `Back`, `Back Stats` *Drone*/*Husk*, and `Back Text` *Crowd Member*), 2-line condensed titles, `#000000`-bordered white boxes, full-bleed `Zal` cards, and automatic `SR001.png` baked-stat masking.
  - `CatalogCardTile.tsx` renders `<RemnantsCard />` across `Deck Builder` and `Codex & Rules` (including all 16 Faction Rules/Keywords cards and Token Backs).
  - `devAccess.ts` + `TopBar.tsx` + `App.tsx` separate public player navigation (`Play` · `Deck Builder` · `Codex & Rules`) from local/admin dev tools (`Card Studio` · `Lab / Harness`), which are automatically available on `localhost`/Vite dev or via `?admin=1` (with a 1-click `Public View` header toggle to preview the clean public UI).
  - `CardStudioView.tsx` provides live drag-to-pan/zoom per-card artwork framing, custom PNG/SVG image upload or stock-art swap, global Classic skin tuning across a 6-layout stress-test sheet, scratch card prototyping, and dependency-free `1×`/`1.5×`/`2×` (300-DPI) PNG + JSON config export.
  - `BoardCardTile.tsx` and `HandZone.tsx` apply per-card `boardFocalY` artwork crops and show a delayed, pointer-events-none floating `<RemnantsCard />` hover preview (`MatchCardHoverPreview.tsx`) with live green/amber/rose stat modifiers (strictly preserving zero art preview in `InlineCardDrawer.tsx`).
- **Baked Canon Runtime & Retired CSV Data Importer (`App.tsx`, `TopBar.tsx`, `CodexRulesView.tsx`):**
  - `App.tsx` reads `createSeedDataset()` directly (purging legacy `remnants_workbench_dataset_v2` `localStorage` overrides so browsers never drift from canonical card data or the Online 1v1 Worker).
  - Global `Export Repo JSON` CTA removed from `TopBar.tsx`; navigation ordered `Play` · `Deck Builder` · `Codex & Rules` · `Lab / Harness`.
  - Defunct `DataImporterView.tsx` replaced by **`CodexRulesView.tsx`** (`Faction Databanks` with tiered `L0–L4` rules, keywords, and reference/token card art; `Core Rulebook` chapters; searchable `Keywords & Rulings` glossary; and visual/list `Card Codex` with Chronites Past/Future `Flip`).
- **Player-Facing 3-Column `DeckBuilderView.tsx` & Universal Deck Sharing (`deckShare.ts` + `deckShare.test.ts`):**
  - 3-column builder with **Visual Card Grid** + **Simple List View** toggle (`CatalogCardTile.tsx`), in-place Chronites **`Flip (Past ↔ Future)`**, **`Review Visual Deck`** modal with copy-count badges, `Or Below / Exact` Loyalty filter, collapsible **Advanced Filters** (`Location`, `Type`, `Textless Only`, `Cost/ATK/HP/SPD/DUR` numeric comparisons), and 4-mode **Deck Analysis** chart (`Average Cost Curve`, `Card Types`, `Factions`, `Loyalty Levels`).
  - Hybrid 4-Point Loyalty UX (auto-bumps Loyalty/Zal when adding cards within the 4-pt cap while preserving manual `−/+`, `2/2` Leading tie-break swap, live **Unlocked Faction Rules** preview, and 1-click deep-links into `Codex & Rules`).
  - Official Playtest Decks open in a clean read-only preview with archetype guides (auto-cloning on edit or via `Clone & Customize`), and universal `?d=ID:QTY,...` shareable URLs, `4x Card Name` text lists, and JSON work across incoming browser URLs, `DeckBuilderView.tsx`, and Online 1v1's `PlayLobby.tsx`.
- **Canonical CSV Playtest Decks Only in UI:** Legacy AI Studio starter decks (`createStarterDecks` / `classicStarterDecks`) are removed so all deck pickers display strictly the canonical 40-card CSV playtest decks (`createPlaytestDecks`) plus user custom decks.
- **`Play` Tab (Default):** `PlayLobby.tsx` (Local **Play vs AI** & **Watch AI vs AI** toggle with Bot Lab Generation dropdowns driven by `BOT_BRAIN_OPTIONS` — retiring legacy `heuristic`/`random` bots — plus live Online 1v1 Create/Join/Spectate/Deck Picker/URL+Code+JSON Import/Ready) → `PlayerMatchView.tsx` (Single-Player POV layout + AI-vs-AI observer playback strip `[Pause/Resume | Step 1 Action | 120ms/380ms/750ms Speed | Reveal/Hide Hands | Undo | Rematch]`, dual-hand click-to-inspect compact strips, per-seat `Bot · Gen-###` badges, sticky Turn/Phase/Reply strip, direct-attack HP pill transformation, collapsible Right Drawer `[Inspector | Log | Zones]`, `Auto-Pass Empty / Hold Priority`, live connection & Rematch vote cues, `Zal + L4: 6-card start` Mulligan badge).
- **`Lab / Harness` Tab:** `RulesHarnessView.tsx` + `DeckSetupPanel.tsx` preserved for 2P Hotseat, Solo vs Bot, and Bot-vs-Bot Spectator Mode — upgraded with independent **P1 Bot Generation** and **P2 Bot Generation** dropdowns (`BOT_BRAIN_OPTIONS`, defaulting to `DEFAULT_BOT_BRAIN` `'champion'`, resolved via `getResolvedBotLabInstance`), Pause-on-Phase (`S/D/G/C/R/E` + `Every Phase` + `Step 1 Action`), grouped/filterable Action Log, Undo, and Sandbox.
- **Stat Delta Visualizer:** `src/components/statDiff.ts` + `statDiff.test.ts` (green/red/amber stat gain/loss/damage deltas vs. printed/token baselines on tiles & inspector).

## Priority Next Milestones
1. **Board Tile Readability & Hover Tooltips:** Make board cards easier to scan at a glance — either slightly roomier tile layout on `1280×800` / `1440×900` screens and/or a crisp hover tooltip showing full rules text, type, stat deltas, and attached MP/absorbed/banished summaries (still keeping `InlineCardDrawer.tsx` strictly free of art preview).
2. **Playtest Polish for Live 1v1:**
   - Subtle visual/optional-audio cue when priority or a Reply Window passes to you (so friends don't miss their turn when tabbed out).
   - Clearer visual callouts for triggered effects, combat arrows/flash, and Zone Viewer ergonomics.
   - Smooth responsive layout checks across standard laptop widths (`1280×800`, `1440×900`, `1920×1080`).
3. **Card Art & Card Backs Polish:** Ensure all faction card backs (including Zal) and local art paths render crisply in both local dev and deployed Cloudflare Static Assets.

## Sync & Safety Reminder
- Always run `npm.cmd run check` (`tsc --noEmit`, all tests including `statDiff.test.ts`, and `vite build`) before committing.
- Stage only Track 4 files before committing.
