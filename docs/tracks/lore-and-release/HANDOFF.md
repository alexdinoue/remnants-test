# Track 5 Handoff — Lore, Story Beats & Release Roadmap (`Remnants [5]`)

> **Read first:** `AGENTS.md`, `docs/tracks/README.md`, `docs/balance/RELEASE_PLAN_DRAFT.md`, `docs/lore/LORE_BIBLE_AND_IMPLICATIONS_DRAFT.md`, `docs/release/STORY_BEAT_WAVE_OUTLINE.md`, and `docs/release/PRODUCT_AND_RELEASE_STRATEGY.md`.

## Scope & Strict Disjoint File Ownership
- **Exclusive Write Scope:**
  - `docs/lore/**` (canon lore bible, faction dossiers, card-by-card lore & deferred worldbuilding, flavor-text drafts, story-beat scripts)
  - `docs/release/**` (narrative wave schedules, story chapter outlines, `"Alliance"` faction-pact briefs, **product/beta/budget/physical LCG & YouTube devlog strategy**)
  - `docs/tracks/lore-and-release/HANDOFF.md`
- **Read-Only Inputs (NEVER edit directly — coordinate via `send_message`):**
  - `src/data/raw/seedTabs.json` & `data/playtest-decks.csv` (**Track 3: Card Balance & Meta Lab**, ID `874f2540-0ea7-47b2-a826-8adb2671602d`)
  - `src/engine/**` & `docs/CANON_RULINGS.md` (**Track 2: Rules, Core Engine & Online 1v1**, ID `89350dd1-e3a7-417a-ba02-ca0335713146`)
  - `src/components/**` & `public/**` (**Track 4: Player UI, Readability & Polish**, ID `bbef16da-3603-411c-a0b5-3be47e2fcf08`)
  - `src/sim/**` (**Track 1: Bot Lab & AI Evolution**, ID `7de2e3b1-3916-4c35-91fe-5ebcf475c4c2`)
- **Git Guardrail:** Do not run `git commit` or `git push` directly when sibling tracks are active on `main`; notify Track 3 via `send_message` to serialize commits cleanly.

## LOCKED Multiverse Canon & Product Pillars (`Dec 14, 2026` — v2.2)
1. **Parallel Universes & Central Zal Hub (LOCKED):**
   - Factions hail from **parallel universes** once linked, ruled, muted, and experimented on through the **central Zal realm** (with more unopened realms beyond Set 1).
   - **1,000–10,000+ years ago**, a **Rebellion** overthrew the Zal and disconnected the realms. Pathways reopened (likely starting from `Kingdom`), leading realms to the **"Remnants"** of the Zal Empire in the central hub, sparking cross-realm wars (`Invasion Mode` = canon campaign simulation; players = realm avatars / army leaders; `Loyalty 1–4` = force concentration anchoring native magic rules), and eventually **waking the Zal from within their abandoned hub cities**.
2. **Non-Canon Prototype Art & 100% Human Art/Audio Direction (LOCKED):**
   - Current `public/cards/*.png` silhouettes are non-canon placeholder icons. Avoid AI-generated art/music in public releases; leverage staged human-crafted vector/linocut sigil art, human-composed music loops (`3–4` tracks), and tactile SFX (`~$2k–$4.5k` staged polish budget).
3. **Community-First Free Model (Informed by *ROZO* Lessons):**
   - Keep **100% of gameplay free** (including custom lobbies, ranked 1v1, future `2v2`, and all released cards—never paywall matchmaking/lobbies). Monetize lightly via optional Ko-fi/Patreon or `$5–$10` cosmetic Supporter Pack; save crowdfunding strictly for proven demand (art/music/campaigns/physical LCG sets) without fulfillment debt.
4. **Two-Ring Beta & Wave Rollout (`Wave 1` → `Wave 6` → `Alliance`):**
   - Avoid giving public beta players all `270` cards and then taking `180` cards away at 1.0 launch; instead default public players to **`Wave 1 (KG · SR · AR)`** while keeping an opt-in **"Playtest Lab (Unreleased Full Set 1)"** custom mode for inner-circle testers (`Wave 1` → `Wave 2: Machines` → `Wave 3: Reanimators` → `Wave 4: Gene Hunters` → `Wave 5: Chronites` → `Wave 6: Zal` → `Set 2: Alliance`).
5. **YouTube Devlog Funnel:** Pivot Alex's *9 Kings*-adjacent YouTube channel toward game design, AI Bot Lab balance stories, and *Remnants*/*ROZO* design craft to recruit the initial `30–100` core beta testers.

## Next Milestones
1. Confirm **Two-Ring Beta** gating preference with Alex (`Wave 1` default front door + opt-in `Full Set 1` Balance Lab vs. full-open beta) so Track 2 & Track 4 wire the exact UI toggle needed.
2. Draft a concrete **SFX Cue List (~45 cues) & 4-Track Music Commissioning Brief** (`docs/release/AUDIO_AND_ART_COMMISSION_BRIEF.md`) if Alex wants ready-to-post specs for composers/sound designers/vector artists.
3. Author **Wave 1 In-Client Lore Codex (`docs/lore/WAVE_1_CODEX.md`)** and revisit deferred Part II lore nuances when ready.
