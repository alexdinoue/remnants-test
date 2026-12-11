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

## Current Baseline (Coach Pass 3 + Specialist Architecture + `gen-030` 15-Deck Converged Champion)
- **Hybrid AI Coach Pass 3 + Archetype/Deck-Specialist Genome Architecture is live and converged across all 15 canonical 40-card decks:**
  - `src/sim/ai/genome.ts` (`BASELINE_GENOME`, `GUIDELINE_GENOME`, static JSON-synced `CHAMPION_GENOME` = `gen-030` -> `data/ai/champion.json`, `GEN_002_GENOME`, `GEN_006_GENOME`, `GEN_008_GENOME`, `GEN_011_GENOME`, `GEN_017_GENOME`, `GEN_022_GENOME`, `GEN_030_GENOME`, layered `archetypeWeights` + `deckWeights` merged via WeakMap-cached `resolveEffectiveGenome`, `mutateGenome` supporting `targetArchetype` & `targetDeckId`)
  - `src/sim/bots.ts` (`BOT_LAB_GENERATIONS` browser-safe metadata registry ordered newest/champion first: `'champion'` [`gen-030`], `'gen-022'`, `'gen-017'`, `'gen-011'`, `'gen-008'`, `'gen-006'`, `'gen-002'`, `'guideline'` [`gen-001`], `'baseline'` [`gen-000`]; `getBotByName` resolving all promoted generations)
  - `src/sim/ai/archetype.ts` (5 designer macro archetypes + runtime 40-card `analyzeDeckWinPlan` tagging `winConCardIds`/`engineCardIds`/`fodderCardIds` & `primaryWinPlan` including `DRONE_SWARM`, `MILL_LOCKOUT`, `DIRECT_BURN`, and `Full Gene Hunters` `SCALING_PAYOFF`)
  - `src/sim/ai/factions.ts` & `src/sim/ai/evaluateState.ts` (Sorcerers L1 `D (Auto)` Discard-MP recovery credit + Sorcerers L3+ 3-MP permanent draw floor + `Drain X` useful attach cap, exact faction Draw-phase modifier horizon simulation in `computeDeckSurvivalStatus`, Drone token trade calibration, and automatic archetype/deck weight resolution)
  - `src/sim/ai/hybridBot.ts` (Selective **2-Ply Beam Turn Sequencer** with dynamic big-board beam tightening for 6-slot `Zal Home` fields, **Multi-Attacker Combat Gang-Up Planner**, universal `Any`-row Front/Back placement for `Ultimate Lifeform` / `Zal Home` / `Zal Mystic`, and Pure Zal over-hand-cap tutor restraint)
  - `scripts/train-bots.ts` (**Zero-bias duplicate-deal cross-deck matchups** + `--archetype <ARCH>` and `--specialist <deckId>` specialist training modes)
  - Unit tests: `src/sim/ai/hybridBot.test.ts` + `src/sim/ai/botLab.test.ts` (all 235 repo tests green, including Dec 12 Rules Audit AI polish for `Whirling Golem` own-field attach discipline + `Starved Wraith` free-refill synergy, `Reanimators [L2] GS (Auto)` discard prioritizing `"can't be played while in a hand"` / Reanimate fuel over `Living` minions, `HP: —` Front non-blocking awareness, dormant `0/2` `Immortal Construct` finish-off priority, 0-MP Sorcerers Absorb fodder valuation, and 2-ply no-op pruning; verified across 1,150+ full 15-deck games on `main` @ `78a9a63` with `0 STUCK / 0 ENGINE_ERROR / 0 INVARIANT_VIOLATION` and Gen 32–34 confirming `gen-030` convergence at ~50.0%).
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
