# Track 4 Handoff — Player UI, Readability & Visual Polish (`Remnants [4]`)

> **Read first:** `AGENTS.md`, `docs/tracks/README.md`, and `docs/tracks/manager/HANDOFF.md` (for live peer Track IDs & Wave 1 Soft-Launch status).

## Scope & File Ownership
- **Write scope (exclusive):**
  - `src/components/**` (`PlayerMatchView.tsx`, `PlayLobby.tsx`, `PlaytestUnlockModal.tsx`, `releaseConfig.ts`, `BoardCardTile.tsx`, `HandZone.tsx`, `InlineCardDrawer.tsx`, `FactionEffectsPanel.tsx`, `RulesHarnessView.tsx`, `DeckSetupPanel.tsx`, `DeckBuilderView.tsx`, `DeckSelectorPicker.tsx`, `deckCatalogFilter.ts`, `CodexRulesView.tsx`, `CatalogCardTile.tsx`, `RemnantsCard.tsx`, `CardStudioView.tsx`, `MatchCardHoverPreview.tsx`, `BattlefieldTetherOverlay.tsx`, `tokenFace.ts`, `replyPhaseLocks.ts`, `promptTargetMap.ts`, `matchVisualFeedback.ts`, `matchAudioAndAlerts.ts`, `cardVisualConfig.ts`, `cardPngExporter.ts`, `devAccess.ts`, `TopBar.tsx`, `deckShare.ts`, `statDiff.ts`, etc.)
  - `src/App.tsx`, `src/index.css`, `index.html`
  - `public/**` (card art, sleeves, faction icons, audio cues)
  - `docs/tracks/ui-ux/HANDOFF.md`
- **Do NOT edit:** `src/engine/**`, `src/sim/**`, `worker/**`, `src/net/**`, `src/data/**`. (Coordinate contract changes on `MatchController`, `playtestPreferences.ts`, or `projection.ts` with Track 2 via Track 0.)

## Hard Designer UI Preferences (NEVER Violate)
1. **NO card art preview or lightbox in `InlineCardDrawer.tsx`:** Keep the right-hand card inspector strictly focused on text, stats, deltas, abilities, and attachments.
2. **Strict Outside-In Board Row Order:**
   - Viewer (Bottom): **`Non-Slot Front > Front > Back > Non-Slot Back`**
   - Opponent (Top): **`Non-Slot Back > Back > Front > Non-Slot Front`**
3. **Always Display Card Type & Non-Obscured Stats:** Every card surface must show card type + Unique + faction/loyalty, and targeting badges (`Attack Target`, `Attach MP`) must NEVER cover ATK/HP/DUR stats.
4. **Public-Knowledge Cardbacks & Tokens:** Respect `src/engine/projection.ts` (`isHiddenCard`) — flipped cardbacks, MP cards, and hand/board tokens display their public original face; only normal unrevealed opponent hand cards and redacted deck cards show `/cards/SLEEVE.svg`.

## Current Game & UI Baseline (`Dec 14, 2026` — Wave 1 Soft Launch)
- **Live Two-Ring Soft Launch (`https://remnants-tcg.udonster.workers.dev`):**
  - **Public Front Door (`PUBLIC_BETA_FORMAT = 'wave1'`):** Defaults new visitors to `Wave 1: The Hub Reopens (Kingdom · Sorcerers · Arena)` (`90` playable cards, `19` Wave-1 legal playtest decks led by `Wave 1 Even Kingdom` vs `Agro Arena Kingdom`, Wave-1 Lore Codex, and Wave-1 Deck Builder/Lobby filtering). Public nav hides dev-only `Card Studio` & `Lab / Harness` tabs (`devAccess.ts`, unlockable on `localhost` or `?admin=1`).
  - **Extended Beta Vault & Private Friend Invites (`PlaytestUnlockModal.tsx`, `PlayLobby.tsx`, `App.tsx`):** Host passcode (`verifyHostPlaytestKey`) unlocks `Balance Lab: Full Set 1 (All 8 Factions)` (`82` playtest decks, `270` playable cards) and `Full Set 1 (Invite-Only)` rooms; `Copy Private Invite Link` embeds `?room=CODE&invite=TOKEN` so invited friends bypass passcodes and auto-unlock all 8 factions in their browser upon joining.
  - **Offline `alexinoue.com/remnants/deck-builder/` Importer, Post-Game Deck Swap & Cookie Save:** Inline URL/code/text/JSON importer in both Solo and Online Room lobbies (supporting bare `ZL003` Void 0-Loyalty URLs, `2/2` Leading tie-break swap, and automatic persistence to `My Decks`), **`Change Decks (Room Lobby)`** button alongside `Request Rematch` on `PlayerMatchView.tsx` (`controller.onReturnToLobby`), dual Cookie + `localStorage` settings persistence (`playtestPreferences.ts`), and central social/supporter URL constants (`DISCORD_INVITE_URL`, `YOUTUBE_CHANNEL_URL`, `SUPPORTER_URL`, `EXTERNAL_WEB_DECKBUILDER_URL`) in `src/components/releaseConfig.ts`.
- **Core UI Surfaces:**
  - `PlayerMatchView.tsx` + `BattlefieldTetherOverlay.tsx` + `replyPhaseLocks.ts`:
    - **Rock-Steady Pinned Bot Playback & Speed Dock:** Fixed-height sticky dock above the board in AI-vs-AI & Solo vs. Bot with locked pixel button widths (`Pause/Resume`, `Step 1`, speed presets, `P` / `Space` / `.` keyboard shortcuts) so controls never shift by 1px.
    - **Per-Phase Reply Window Locks (`S · D · G · C · R · E`):** Interactive phase Reply Stop toggles (`replyPhaseLocks.ts`, persisted in `localStorage`) with 1-click `Reset Stops` and single-dispatch auto-pass safety during muted phases.
    - **Token Faces, Clown Naming & Public "Other Side" Inspection (`tokenFace.ts`):** Canonical active faces for all 9 tokens/cardbacks (`MP`, `Crowd Member`, `Drone`, `Husk`, `Void Card`, `Clown` [`TOKEN_CLOWN.svg` — never `"Mimic"`], `Purity Token`, `Barracks Recruit`, `Generator Spell` [`TOKEN_ZAL.svg`]), exposing pristine printed **"Other Side"** via side-by-side dual `<RemnantsCard />` hover (`MatchCardHoverPreview.tsx`) and zero-art `TokenOtherSideDetails` inside `InlineCardDrawer.tsx` while keeping `isHiddenCard` opponent cards redacted.
    - **Direct Board/Hand Targeting, Drag-and-Drop & Tactile Feedback:** Direct prompt clicking (`promptTargetMap.ts`), HTML5 Drag-and-Drop (hand → slot/Non-Slot, hand MP → Sorcerer, attacker → enemy/player HP), SVG curved Bezier combat/stack/shelter tethers (`BattlefieldTetherOverlay.tsx`), floating state-diff delta & destroyed-ghost badges (`matchVisualFeedback.ts`), WebAudio priority chime + `document.title` alerts (`matchAudioAndAlerts.ts`), surfaced `READY` Faction Rules pills, `→ Combat` / `Pass Turn` smart phase stepping, batch Crowd tap (`All +N Cheers` / `All +N Boos`), single-row horizontal `HandZone.tsx` dock, adaptive slim `0/5` empty lanes, Arena `Headliners: X/Cap Active` indicator, and 2-click mid-game `Decks` / `Lobby` confirmation.
  - `DeckSelectorPicker.tsx` + `deckCatalogFilter.ts`: Searchable multi-pill deck palette across Solo, AI-vs-AI, Online 1v1, Deck Builder, and Harness.
  - `DeckBuilderView.tsx` & `CodexRulesView.tsx`: 3-column visual/list deckbuilder + `World & Lore`, `Faction Databanks` (with Wave-1 Dossiers), `Core Rulebook`, `Keywords & Rulings`, and `Card Codex`.
  - `RemnantsCard.tsx` + `CardStudioView.tsx`: Live Affinity Classic 6-layout renderer over `/public/cards` & `/public/faction-icons` with 300-DPI PNG export.

## Priority Next Milestones
1. **Community & Supporter Links (`src/components/releaseConfig.ts`):** Populate `DISCORD_INVITE_URL`, `YOUTUBE_CHANNEL_URL`, and `SUPPORTER_URL` (Ko-fi / Patreon) as soon as Alex provides the live URLs.
2. **Phase 2 Human Audio & Art Wiring (With Track 5):** Wire real card-foley SFX cues and updated human vector card assets (including final token artwork replacing `TOKEN_CLOWN.svg` / `TOKEN_ZAL.svg`) into `/public/` per `docs/release/AUDIO_AND_ART_PRODUCTION_PLAYBOOK.md`.

## Sync & Safety Reminder
- Always run `npm.cmd run check` (`tsc --noEmit`, all unit & engine tests, and `vite build`) and stage only Track 4 files before committing.
