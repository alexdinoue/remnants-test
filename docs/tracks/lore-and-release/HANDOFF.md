# Track 5 Handoff — Lore, Story Beats & Release Roadmap (`Remnants [5]`)

> **Read first:** `AGENTS.md`, `docs/tracks/README.md`, `docs/balance/RELEASE_PLAN_DRAFT.md`, `docs/lore/LORE_BIBLE_AND_IMPLICATIONS_DRAFT.md`, `docs/release/STORY_BEAT_WAVE_OUTLINE.md`, and `docs/release/PRODUCT_AND_RELEASE_STRATEGY.md`.

## Scope & Strict Disjoint File Ownership
- **Exclusive Write Scope:**
  - `docs/lore/**` (canon lore bible, faction dossiers, card-by-card lore & deferred worldbuilding, flavor-text drafts, story-beat scripts)
  - `docs/release/**` (narrative wave schedules, story chapter outlines, `"Alliance"` faction-pact briefs, **product/hosting/physical LCG & go-to-market strategy**)
  - `docs/tracks/lore-and-release/HANDOFF.md`
- **Read-Only Inputs (NEVER edit directly — coordinate via `send_message`):**
  - `src/data/raw/seedTabs.json` & `data/playtest-decks.csv` (**Track 3: Card Balance & Meta Lab**, ID `874f2540-0ea7-47b2-a826-8adb2671602d`)
  - `src/engine/**` & `docs/CANON_RULINGS.md` (**Track 2: Rules, Core Engine & Online 1v1**, ID `89350dd1-e3a7-417a-ba02-ca0335713146`)
  - `src/components/**` & `public/**` (**Track 4: Player UI, Readability & Polish**, ID `bbef16da-3603-411c-a0b5-3be47e2fcf08`)
  - `src/sim/**` (**Track 1: Bot Lab & AI Evolution**, ID `7de2e3b1-3916-4c35-91fe-5ebcf475c4c2`)
- **Git Guardrail:** Do not run `git commit` or `git push` directly when sibling tracks are active on `main`; notify Track 3 via `send_message` to serialize commits cleanly.

## LOCKED Multiverse Canon & Release Pillars (`Dec 14, 2026` — v2.1)
1. **Parallel Universes & Central Zal Hub (LOCKED):**
   - Each faction hails from a **parallel universe** once linked through, ruled, muted, and experimented on by the **central Zal realm** (with more unopened realms beyond Set 1).
   - **1,000–10,000+ years ago**, a **Rebellion** overthrew the Zal and disconnected the universes. Millennia later, the way back reopened (likely starting from `Kingdom`), leading realms to the **"Remnants"** of the Zal Empire in the central hub, sparking cross-realm wars (`Invasion Mode` = canon campaign simulation; players = realm avatars / army leaders; force concentration = `Loyalty 1–4` bringing native magic rules into foreign realms), and eventually **waking the Zal from within their abandoned hub cities**.
2. **Non-Canon Prototype Art Guardrail (LOCKED):**
   - Vector silhouettes in `public/cards/*.png` are **placeholder/composite prototype art**—never derive literal world canon from stock icon shapes.
3. **Locked Faction Origins Under Zal & Proto-Mechanics:**
   - `Kingdom` (taught magic & building by Zal), `Sorcerers` (biologically related to Zal), `Arena` (entertainment realm made/repurposed by Zal), `Machines` (created by Zal before cutoff, currently self-running; first faction Alex designed), `Reanimators` (Zal-venerating cult likely branched off from Sorcerers; `RA020 Lonely Visage` = minor living creature whose Bury cost counts people it buried; `RA018 Altar of Desire` = local Reanimator creation), `Gene Hunters` (Zal's bio-experiments; intentionally no `[L2]`/`[L4]` rules), `Chronites` (rock/crystal bird-angel space-time beings likely in created pocket dimensions; `CN030 Tachyonite // CN029 Etinoyhcat` paradoxical backward-in-time particle creature), `Zal` (no special faction rules so usable in any realm, taxed `T` as former rulers, preserves basic/ancestral forms of other factions' abilities across `ZL001–030`).
4. **Tone (LOCKED):** Serious mythic overarching story with wry dry-wit flashes; individual cards reflect each parallel universe's own local baseline for "normal."
5. **Story-Beat Wave Sequence & Product Scope:**
   - **Wave 1 (`Kingdom · Sorcerers · Arena`) → Wave 2 (`+ Machines`) → Wave 3 (`+ Reanimators`) → Wave 4 (`+ Gene Hunters`) → Wave 5 (`+ Chronites`) → Wave 6 (`+ Zal` Finale) → Wave 7+ (`"Alliance"` Dual-Faction Era)**.
   - **Product, Release Cadence, Hosting Economics, Physical LCG & Marketing Strategy** live inside **Track 5 (`docs/release/PRODUCT_AND_RELEASE_STRATEGY.md`)** unless/until dedicated billing or external site engineering requires a separate code track.

## Next Milestones
1. Refine **Release Schedule, Pricing/Supporter Perks, Physical LCG/PnP Packaging, and Go-To-Market Plan** with Alex in `docs/release/PRODUCT_AND_RELEASE_STRATEGY.md`.
2. Author **Wave 1 In-Client Lore Codex (`docs/lore/WAVE_1_CODEX.md`)** once ready for Track 4 UI integration.
3. Revisit deferred lore details (`Chronites` sub-origin, exact realm-rewriting mechanics, and faction friendships/hatreds chart) in a later lore pass.
