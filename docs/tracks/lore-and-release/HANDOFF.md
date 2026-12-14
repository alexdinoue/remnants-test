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
- **Git Guardrail:** Coordinate git commits with Track 3 when concurrent tracks are active on `main`.

## Locked Release & Narrative Pillars (Dec 14, 2026)
1. **Holistic Set 1 World (`8` Factions, `270` Playable Cards + `16` Rules Cards), Staged Narrative Rollout:**
   - **Wave 1 Launch Triad:** **`Kingdom` + `Sorcerers` + `Arena`**.
   - **Episodic Story-Beat Expansions:** Remaining non-Zal factions (`Reanimators`, `Machines`, `Gene Hunters`, `Chronites`) release over time with story beats.
   - **Set 1 Finale:** **`Zal`** releases **last** out of Set 1 (`0-Loyalty`, `T` faction-count taxes, `Void Cards`, and the three `Unique All` `Experiments`: `Mirror`, `Chimera`, `Purity`).
   - **Post-Zal Set 2 Era (`"Alliance"`):** Dual-faction `"Alliance"` cards belonging to two factions at once, accompanied by story beats depicting inter-faction pacts.

## Current Deliverables Completed (Dec 14, 2026)
1. **Full 293-Row Canon & Art Audit:** Audited all `270` playable cards, `16` Faction Rules/Keywords cards, `7` card backs, all `16` non-Card-List tabs of `src/data/raw/seedTabs.json`, `docs/CANON_RULINGS.md`, and representative `public/cards/*.png` / `ZLB01.svg` / `SLEEVE.svg` vector art.
2. **Published [LORE_BIBLE_AND_IMPLICATIONS_DRAFT.md](file:///c:/Users/udons/Documents/GitHub/remnants-test/docs/lore/LORE_BIBLE_AND_IMPLICATIONS_DRAFT.md):**
   - **Part I (Explicit Canon):** World premise (`Welcome to Remnants` + `Invasion Mode`), visual style & vector motifs (`Style Standards` + `public/cards/`), faction-by-faction roster & `Unique` / `Textless` / `Living` / `Past->Future` / `Zal` catalogs, plus Alex's confirmed canon notes (`GHR01` missing `[L2]`/`[L4]`, `RA020 Lonely Visage` Living in lore, `CN029/CN030` swapped print `num` order, `ZL003 Experiment: Purity` `0-Loyalty` + `1/1/1/1` lore).
   - **Part II (Implied Worldbuilding & Open Questions):** Multi-era mosaic hypothesis, Zal Empire collapse & `Experiments` triad analysis, cross-faction threads (`Tired` tribe + `Beverage Distributor`, `Scholar`/`Archer`/`Arena`/`Oblivion`/`Virus` lineages, `Machines` absent creators, `Chronites` schism), and `8` high-leverage canon questions for Alex.
3. **Published [STORY_BEAT_WAVE_OUTLINE.md](file:///c:/Users/udons/Documents/GitHub/remnants-test/docs/release/STORY_BEAT_WAVE_OUTLINE.md):**
   - Full Wave 1 (`Kingdom · Sorcerers · Arena`) -> Wave 2–5 (`Reanimators` <-> `Machines` -> `Gene Hunters` -> `Chronites`) -> Wave 6 (`Zal` Set 1 Finale) -> Wave 7+ (`"Alliance"` Dual-Faction Covenants) story-beat outline with suggested `storyChapterId` slugs and `7` candidate cross-faction `"Alliance"` pact concepts.

## Next Milestones (Pending Alex Review & Sign-Off)
1. Collect Alex's answers on the `8` Open Canon Questions in `LORE_BIBLE_AND_IMPLICATIONS_DRAFT.md` Part II §3 (especially Zal's fall, multi-era world origin, `RA020 Lonely Visage`, and `Wave 2/3` order).
2. Author **Wave 1 In-Client Codex Copy (`docs/lore/WAVE_1_CODEX.md`)** and hand off `storyChapterId` metadata to **Track 2** (`ReleaseFormatSpec`) and **Track 4** (UI Codex/drawer).
3. Draft optional 1-line flavor epitaphs for Wave 1 (`Kingdom`, `Sorcerers`, `Arena`) once tone/voice is locked.
