# Track 1 Handoff — Bot Lab & AI Evolution (`Remnants [1]`)

> **Read first:** `AGENTS.md`, `docs/tracks/README.md`, and `docs/AI_GUIDELINES.md`.

## Scope & File Ownership
- **Write scope (exclusive):**
  - `src/sim/**` (`src/sim/bots.ts`, `src/sim/legalActions.ts`, `src/sim/runner.ts`, `src/sim/ai/**`)
  - `scripts/sim.ts`, `scripts/train-bots.ts`
  - `data/ai/**` (`gen-*.json`, `champion.json`, `lineage.json`)
  - `docs/AI_GUIDELINES.md`, `docs/tracks/bot-lab/HANDOFF.md`
- **Do NOT edit:** `src/engine/**`, `src/data/**`, `src/components/**`, `worker/**`, `src/net/**`.
- **Browser-bundle guardrail:** NEVER import `node:fs` or `node:path` inside `src/sim/**` (`PlayerMatchView.tsx` imports `getBotByName` from `src/sim/bots.ts`!). Keep all JSON file I/O inside `scripts/`.

## Current Baseline (Dec 12 Pre-Patch-1 Faction Playbook Overhaul + Specialist Architecture + `gen-030` 51-Deck Champion)
- **Hybrid AI Dec 12 Faction Playbook Overhaul (`docs/balance/BOT_COACHING_BRIEF_DEC12.md`) + Specialist Genome Architecture is live across all 51 categorized 40-card decks:**
  - `src/sim/ai/genome.ts` (`BASELINE_GENOME`, `GUIDELINE_GENOME` with `generation >= 1` card-prior fallback for newly coached Gene Hunters / Arena / Kingdom closers, static JSON-synced `CHAMPION_GENOME` = `gen-030` -> `data/ai/champion.json`, `GEN_002_GENOME`..`GEN_030_GENOME`, layered `archetypeWeights` + `deckWeights` merged via WeakMap-cached `resolveEffectiveGenome`)
  - `src/sim/bots.ts` (`BOT_LAB_GENERATIONS` browser-safe metadata registry ordered newest/champion first: `'champion'` [`gen-030`], `'gen-022'`, `'gen-017'`, `'gen-011'`, `'gen-008'`, `'gen-006'`, `'gen-002'`, `'guideline'` [`gen-001`], `'baseline'` [`gen-000`]; `getBotByName` resolving all promoted generations)
  - `src/sim/ai/archetype.ts` (5 designer macro archetypes + runtime 40-card `analyzeDeckWinPlan` tagging `winConCardIds`/`engineCardIds`/`fodderCardIds` & `primaryWinPlan` including `DRONE_SWARM`, `MILL_LOCKOUT`, `DIRECT_BURN`, and `Full Gene Hunters` `SCALING_PAYOFF`)
  - `src/sim/ai/factions.ts` & `src/sim/ai/evaluateState.ts`:
    - **Deep Gene Hunters Overhaul:** Inherited `Gene` ability/`phaseAuto`/engine-prior board evaluation when tucked under non-suppressed hosts (`!areInstanceGeneEffectsSuppressed`), `isDedicatedTuckGeneCard` separating fragile pure-Gene engines (`Replicating Slimalgae`, `Failed Merge`, `Evergrowing Dinomoss`, `Carnivorous Fungus`) from standalone on-field engines (`Gene Converter`, `Consumption Cube`, `Roaming Researcher`, `Violent Bunker`), exact `consumeAttachedCards` FIFO + facedown-Husk fuel-buffer scoring (`analyzeAbsorbedGeneStack`) preventing `Slimalgae` self-cannibalization at `D`, vulnerable-host stack migration, and accidental LR0 non-GH self-absorb suppression.
    - **Arena Mid/Late-Game Crowd Floating & Uncapped Ramp (`6–7` Crowds):** Dynamic `6–7` Crowd cap (`4.85` per-Crowd ramp valuation), `canReachArenaCostThisTurn` & `hasSpendableArenaTargetThisTurn` own-turn floating when no C/B card is reachable, `reservedFloatCrowds` + multi-ply `8C`/`12B` live threshold bridge (`+12.0`), and single-color opponent-turn Reply Window concentration (`Arena Ramp` `23.5% -> 41.7%` WR vs Top-6 Gauntlet, `AR005 Fan Favorite` casts tripled).
    - **Even Kingdom `LV7–9` Push & Two-Mode `Firestorm` Mastery:** Smooth `coreLv` scaling up to `LV8–9` when holding `Castle` / `Firestorm`, safe-HP `KINGDOM_S_LEVEL_UP` double-level push past `LV6`, Mode A (`LV7–8` `(Hand): Pay 2` board wipe) vs Mode B (`LV9` normal play + `E (Exh)` opponent burn; `Even Kingdom` `14.3% -> 50.0%–58.3%` WR with `12/12` `Firestorm` utilization and `0` stranded; `KG L4 Noble Cavalry` `75.0%` WR).
    - **Reanimators & Anti-Meta Tech:** Live `Living` OPT draw check + `"can't be played while in a hand"` priority across both `PLAY_FROM_HAND_BURY` and `RA_COMPLETE_REANIMATE_COST`, `RA_REANIMATE_FILTER` anti-fodder filtering, `Deconstructor` 4-DMG Building assassination, `Sapper` `+4` Building `getAttackDamageBonus` + `C (Use)` deathtouch gating, `Maneater` `>= 2` enemy `<= 1 HP` sweeper discipline, and `Mimic` `HP - 1` enemy-Front copy fix.
  - `src/sim/ai/hybridBot.ts` (Selective **2-Ply Beam Turn Sequencer**, `FACTION_CUSTOM` `CHOOSE_COST_CARDS` rollout support for `GENE_RULE_ABSORB_HOST`/`TARGET`, `GENE_RULE_MOVE_CARD`/`DEST`, `GENE_RULE_HAND_TO_HUSK`, balanced `DUR`-vs-`HP` `Gene Converter` drains, `Consumption Cube` enemy-stat range gate, and `S -> D -> G` buffered `Roaming Researcher` tutoring)
  - `scripts/train-bots.ts` (**Zero-bias duplicate-deal cross-deck matchups** + `--archetype <ARCH>` and `--specialist <deckId>` specialist training modes)
  - Unit tests: `src/sim/ai/hybridBot.test.ts` + `src/sim/ai/botLab.test.ts` (**all `241/241` repo tests green** + `612` full 51-deck benchmark games across Coaching Passes 1–3 with `0 STUCK / 0 ENGINE_ERROR / 0 INVARIANT_VIOLATION`).
- **Latest Disjoint-Seed All-15-Canonical-Deck Benchmark (`gen-030` = `CHAMPION_GENOME`, Elo `1548.6`, 0 hard failures):**
  - `gen-030` (`CHAMPION_GENOME`) vs `heuristic` (mixed mirror + cross-deck duplicate deals across 15 decks): **42–14 (75.0% WR)**, cutting dead-end penalties by **63% (`213.0 -> 78.0`)** (`Full Gene Hunters` **4–0 / 100%**, `Gene Converter Heaven` **4–0 / 100%**, `Andreas Even Kingdom` **4–0 / 100%**)
  - `gen-030` vs previous 14-deck mirror champion `gen-011`: **30–24 (55.6% WR)** (`75.0%` WR on `Full Gene Hunters`, `Full Machines`, `Arena Ramp`, `Andreas Even Kingdom`)
  - `gen-030` vs `gen-001-guideline`: **31–26 (54.4% WR)** while cutting dead-end penalties by **49% (`118.0 -> 60.0`)**
  - Evolved layers in `gen-030`: 15-deck cross-matchup generalist base (`gen-017`) + `archetypeWeights.PING` (`gen-022`, `70.0%` val WR on `Kingdom Chronites`) + `archetypeWeights.SCALER` (`gen-030`, `76%` dead-end cut across the 10 scaler decks).

## Priority Next Milestones
1. **Curated 2-L4 + 1-Hybrid Per Faction Canonical Deck Suite (with Track 3):** As Track 3 expands/rebalances the in-game 40-card deck suite toward two L4 builds + at least one hybrid per faction, re-run `npm.cmd run train-bots -- --decks all --resume --rebenchmark` and optionally `--specialist <newDeckId>` for signature combo lists.
2. **Empirical `cardPriors.json` Fitting:** Automatically estimate per-card board/hand/mulligan priors from simulated game telemetry, seeded by `docs/AI_GUIDELINES.md`.
3. **Difficulty Profiles (`Easy / Normal / Strong`):** Orthogonal *rozo*-style dials (`valuationFlatness`, search depth/beam width, reply lookahead) selectable in `PlayLobby` (coordinate prop handoff with Track 4).

## Sync & Safety Reminder
- Coordinate with **Track 3 (Balance)** before/after card balance patches: never evolve against mid-flight balance edits; after a balance patch merges to `main`, pull `main` and start a new patch-tagged lineage baseline.
- Always run `npm.cmd run check` and stage only Track 1 files before committing.
