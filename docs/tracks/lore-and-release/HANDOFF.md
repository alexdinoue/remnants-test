# Track 5 Handoff — Lore, Story Beats & Release Roadmap (`Remnants [5]`)

> **Read first:** `AGENTS.md`, `docs/tracks/README.md`, `docs/balance/RELEASE_PLAN_DRAFT.md`, `docs/lore/LORE_BIBLE_AND_IMPLICATIONS_DRAFT.md`, and `docs/release/STORY_BEAT_WAVE_OUTLINE.md`.

## Scope & Strict Disjoint File Ownership
- **Exclusive Write Scope:**
  - `docs/lore/**` (canon lore bible, faction dossiers, card-by-card lore & implied worldbuilding, flavor-text drafts, story-beat scripts)
  - `docs/release/**` (narrative wave schedules, story chapter outlines, `"Alliance"` faction-pact briefs)
  - `docs/tracks/lore-and-release/HANDOFF.md`
- **Read-Only Inputs (NEVER edit directly — coordinate via `send_message`):**
  - `src/data/raw/seedTabs.json` & `data/playtest-decks.csv` (**Track 3: Card Balance & Meta Lab**, ID `874f2540-0ea7-47b2-a826-8adb2671602d`)
  - `src/engine/**` & `docs/CANON_RULINGS.md` (**Track 2: Rules, Core Engine & Online 1v1**, ID `89350dd1-e3a7-417a-ba02-ca0335713146`)
  - `src/components/**` & `public/**` (**Track 4: Player UI, Readability & Polish**, ID `bbef16da-3603-411c-a0b5-3be47e2fcf08`)
  - `src/sim/**` (**Track 1: Bot Lab & AI Evolution**, ID `7de2e3b1-3916-4c35-91fe-5ebcf475c4c2`)
- **Git Guardrail:** Do not run `git commit` or `git push` directly when sibling tracks are active on `main`; notify Track 3 via `send_message` to serialize commits cleanly.

## Confirmed Multiverse Lore & Release Pillars (Updated Dec 14, 2026 — v2)
1. **Parallel Realms & The Central Zal Hub:**
   - Factions inhabit **parallel universes** once ruled, muted, and experimented on by the **Zal** from a **central Zal hub** (with additional unopened realms still sealed beyond Set 1).
   - **1,000–10,000+ years ago**, a **Rebellion** overthrew the Zal and disconnected the universes. Millennia later, the way back reopened (likely starting from `Kingdom`), leading realms back to the **"Remnants"** of the Zal Empire in the central hub, sparking cross-realm wars (`Invasion Mode` = canon campaign simulation; players = realm avatars / army leaders), and eventually **waking the Zal from within their abandoned cities**.
2. **Non-Canon Prototype Art Guardrail:**
   - Vector silhouettes in `public/cards/*.png` are **placeholder/composite prototype art**—never derive literal world canon from stock icon shapes.
3. **Confirmed Faction Origins Under Zal & Proto-Mechanics:**
   - `Kingdom` (taught magic & building by Zal), `Sorcerers` (biologically related to Zal), `Reanimators` (Zal-venerating cult likely branched off from Sorcerers; `RA020 Lonely Visage` is a minor living creature whose Bury cost counts those it buried; `RA018 Altar of Desire` is a local Reanimator creation), `Arena` (entertainment realm built/repurposed by Zal), `Machines` (created by Zal before the cutoff, now self-running; first faction Alex designed), `Gene Hunters` (Zal's own bio-experiments; intentionally no `[L2]`/`[L4]` rules), `Chronites` (rock/crystal bird-angel space-time beings likely in self-created pocket dimensions; exact origin open), and `Zal` (preserves basic/ancestral forms of other factions' abilities across `ZL001–030`).
4. **Recommended Story-Beat Wave Sequence:**
   - **Wave 1:** `Kingdom` + `Sorcerers` + `Arena` (`prologue-hub-reopens`)
   - **Wave 2:** `+ Machines` (`act-2-self-running-forge` — honors Alex's design-order preference & Hub-awakening trigger)
   - **Wave 3:** `+ Reanimators` (`act-3-undying-cult`)
   - **Wave 4:** `+ Gene Hunters` (`act-4-escaped-menagerie`)
   - **Wave 5:** `+ Chronites` (`act-5-wings-in-folded-time`)
   - **Wave 6 (Set 1 Finale):** `+ Zal` (`finale-old-masters-wake`)
   - **Wave 7+ (Set 2 Era):** `"Alliance"` Dual-Faction Frontier Pacts (`serious mythic with wry dry-wit flashes`, respecting each universe's local baseline for "normal").

## Next Milestones
1. Lock Alex's favorite **`Chronites` origin option** (Crystallized Rift-Angels vs. Extradimensional Watchers vs. Stasis-Seal Wardens) and any specific **faction friendships/hatreds** to spotlight first.
2. Coordinate with **Track 2** & **Track 3** if swapping `Wave 2: Machines` / `Wave 3: Reanimators` in `RELEASE_FORMATS` (`docs/balance/RELEASE_PLAN_DRAFT.md`).
3. Draft **Wave 1 In-Client Lore Codex (`docs/lore/WAVE_1_CODEX.md`)** (`The Central Hub`, `Kingdom`, `Sorcerers`, `Arena`) in the confirmed *"serious mythic with wry dry-wit"* voice.
