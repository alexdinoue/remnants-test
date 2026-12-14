# Track 5 Handoff — Lore, Story Beats & Release Roadmap (`Remnants [5]`)

> **Read first:** `AGENTS.md`, `docs/tracks/README.md`, `docs/balance/RELEASE_PLAN_DRAFT.md`, and `src/data/raw/seedTabs.json`.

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

## Locked Release & Narrative Pillars (Dec 14, 2026)
1. **Holistic Set 1 World (`8` Factions, `270` Playable Cards + `16` Rules Cards), Staged Narrative Rollout:**
   - **Wave 1 Launch Triad:** **`Kingdom` + `Sorcerers` + `Arena`**.
   - **Episodic Story-Beat Expansions:** Remaining non-Zal factions (`Reanimators`, `Machines`, `Gene Hunters`, `Chronites`) release over time with story beats.
   - **Set 1 Finale:** **`Zal`** releases **last** out of Set 1 (`0-Loyalty`, `T` faction-count taxes, `Void Cards`, and the three `Unique All` `Experiments`: `Mirror`, `Chimera`, `Purity`).
   - **Post-Zal Set 2 Era (`"Alliance"`):** Dual-faction `"Alliance"` cards belonging to two factions at once, accompanied by story beats depicting inter-faction pacts.

## Initial Mission
1. Excavate **100% of existing lore clues** across `src/data/raw/seedTabs.json` (`270` playable cards — names, types, regions, stats, mechanics, `Past → Future` Chronites progressions, `Living` tags, `Gene` biology, `Zal` Experiments & buildings — plus all `16` Faction Rules/Keywords cards and `public/` card art filenames).
2. Clearly separate **(A) Explicit / Directly Established Canon Clues** from **(B) Implied / Inferred Worldbuilding, Faction Dynamics, Timeline Mysteries, and Narrative Hypotheses** (never hallucinate designer statements — label inferences transparently as hypotheses for Alex to confirm or reshape!).
3. Publish a thorough **`docs/lore/LORE_BIBLE_AND_IMPLICATIONS_DRAFT.md`** and **`docs/release/STORY_BEAT_WAVE_OUTLINE.md`**, update this `HANDOFF.md`, stage strictly `docs/lore/**`, `docs/release/**`, and `docs/tracks/lore-and-release/HANDOFF.md` if committing, and report findings clearly in chat.
