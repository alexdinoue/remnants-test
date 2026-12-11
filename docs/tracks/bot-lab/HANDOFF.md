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

## Current Baseline (Synced to `main` @ `b764ab1`+)
- **Hybrid AI Phase 1 + Generational Bot Lab is live and verified:**
  - `src/sim/ai/genome.ts` (`BASELINE_GENOME`, `GUIDELINE_GENOME`, static JSON-synced `CHAMPION_GENOME` -> `data/ai/champion.json`, `GEN_002_GENOME` -> `data/ai/gen-002.json`, `GEN_006_GENOME` -> `data/ai/gen-006.json`, `GEN_008_GENOME` -> `data/ai/gen-008.json`, `mutateGenome`)
  - `src/sim/bots.ts` (`BOT_LAB_GENERATIONS` browser-safe metadata registry ordered newest/champion first without `heuristic`/`random`; `getBotByName` resolving `'champion'`, `'gen-008'`, `'gen-006'`, `'gen-002'`, `'guideline'`/`'gen-001'`, `'baseline'`/`'gen-000'`, `'hybrid'`, `'heuristic'`, `'random'`)
  - `src/sim/ai/archetype.ts` (5 designer macro archetypes: `BLITZ_AGRO`, `AGRO_MIDRANGE`, `PING`, `SCALER`, `GIMMICK` + public-only opponent inference + dynamic `dangerHpThreshold`)
  - `src/sim/ai/telemetry.ts` (all 7 designer Dead-End Telemetry Detectors + deterministic MM Bradley-Terry Elo)
  - `src/sim/ai/factions.ts`, `src/sim/ai/evaluateState.ts`, `src/sim/ai/hybridBot.ts`, `src/sim/ai/unstuck.ts`
  - `scripts/train-bots.ts` (`npm.cmd run train-bots`) with Hall-of-Fame sparring league, disjoint-seed validation gates, and lineage tracking in `data/ai/lineage.json`.
  - Unit tests: `src/sim/ai/hybridBot.test.ts` + `src/sim/ai/botLab.test.ts` (all repo tests green).
- **Latest Fresh-Seed 12-Deck Validation (`seed 20269999`, 0 `STUCK`/`ENGINE_ERROR`/`INVARIANT_VIOLATION`):**
  - `gen-008` (`CHAMPION_GENOME`) vs `heuristic`: **108–23 (82.4% WR)**
  - `gen-008` vs `gen-001-guideline`: **72–50 (59.0% WR)**
  - `gen-008` vs coached `gen-000-baseline`: **64–65 (49.6% WR)** — tied on 12-deck holdout because `gen-008` trained only on the 6 `core` decks. Default `hybridBot` currently uses the coached `GUIDELINE_GENOME` (lowest dead-end rate: **79.9/100g**, **-86.9%** vs `heuristic`).

## Priority Next Milestones
1. **All-12-Deck Evolution (`--decks all`):** Train next generations across all 12 playtest decks so champions generalize without overfitting to 6 decks, plus add an ablation CLI mode (inspired by *Runes of Zun*).
2. **Phase 2 — 2-Ply Turn Sequencer:** Upgrade `hybridBot` from 1-ply rollout to a fast depth-2/beam turn sequencer so the bot plans multi-action lines (*play ramp/engine → trigger effect → attack*, *Bury Living → Reanimate payoff*, *Sorcerers MP conversion → draw → play*).
3. **Empirical `cardPriors.json` Fitting:** Automatically estimate per-card board/hand/mulligan priors from simulated game telemetry, seeded by `docs/AI_GUIDELINES.md`.
4. **Difficulty Profiles (`Easy / Normal / Strong`):** Orthogonal *rozo*-style dials (`valuationFlatness`, search depth/beam width, reply lookahead) selectable in `PlayLobby` (coordinate prop handoff with Track 4).
5. **Manager Coach Loops:** Periodically mine losing replays & dead-end telemetry (especially `Hand Destruction Sorcs` 41-turn stalemates, `Machines` mid-game scaling, `Arena` Crowd/Sideline/Headline timing, and `Gene Hunters` Absorb/Consume planning).

## Sync & Safety Reminder
- Coordinate with **Track 3 (Balance)** before/after card balance patches: never evolve against mid-flight balance edits; after a balance patch merges to `main`, pull `main` and start a new patch-tagged lineage baseline.
- Always run `npm.cmd run check` and stage only Track 1 files before committing.
