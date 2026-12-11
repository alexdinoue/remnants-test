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

## Current Baseline (Stage 2 AI + `gen-011` 14-CSV-Deck Champion)
- **Hybrid AI Stage 2 + Generational Bot Lab is live and verified across all 14 canonical 40-card CSV decks:**
  - `src/sim/ai/genome.ts` (`BASELINE_GENOME`, `GUIDELINE_GENOME`, static JSON-synced `CHAMPION_GENOME` = `gen-011` -> `data/ai/champion.json`, `GEN_002_GENOME`, `GEN_006_GENOME`, `GEN_008_GENOME`, `GEN_011_GENOME`, optional `turnSeqBeam`/`ply2Beam`, `mutateGenome`)
  - `src/sim/bots.ts` (`BOT_LAB_GENERATIONS` browser-safe metadata registry ordered newest/champion first: `'champion'` [`gen-011`], `'gen-008'`, `'gen-006'`, `'gen-002'`, `'guideline'` [`gen-001`], `'baseline'` [`gen-000`]; `getBotByName` resolving all promoted generations)
  - `src/sim/ai/archetype.ts` (5 designer macro archetypes + runtime 40-card `analyzeDeckWinPlan` tagging `winConCardIds`/`engineCardIds`/`fodderCardIds` & `primaryWinPlan` including `DRONE_SWARM` and `MILL_LOCKOUT`, plus exact 0-Loyalty Pure Zal 0-Tax support)
  - `src/sim/ai/evaluateState.ts` (Drone token trade calibration, non-vanishing `projectedOppLife` near-lethal pressure, pre-combat unblocked/gang-up attack potential, and `computeDeckSurvivalStatus` exact Deck-Out horizon math covering Sorcerers L3 no-reshuffle, Machines L3 `D (Auto)`, Machines L4 `5`-card `+4` reshuffle floor, and opponent mill closing)
  - `src/sim/ai/hybridBot.ts` (Selective **2-Ply Beam Turn Sequencer**, **Multi-Attacker Combat Gang-Up Planner** for 2–3 Drone takedowns, and `MACHINES_G_EXHAUST_FOR_POWER` pre-combat restraint)
  - `scripts/sim.ts` & `scripts/train-bots.ts` (legacy AI Studio `createStarterDecks` pruned — focused strictly on the 14 canonical 40-card CSV playtest decks including `Full Chronites` & `Full Zal`)
  - Unit tests: `src/sim/ai/hybridBot.test.ts` + `src/sim/ai/botLab.test.ts` (all 213 repo tests green).
- **Latest Disjoint-Seed All-14-CSV-Deck Validation (`gen-011` = `CHAMPION_GENOME`, 0 `STUCK`/`ENGINE_ERROR`/`INVARIANT_VIOLATION`):**
  - `gen-011` (`CHAMPION_GENOME`) vs `heuristic`: **66–7 (90.4% WR)** (`heuristic` Elo dropped to `1264.0`)
  - `gen-011` vs previous champion `gen-008`: **36–30 (54.5% WR)**
  - `gen-011` vs `gen-000-baseline`: **39–31 (55.7% WR)**
  - `gen-011` vs `gen-006`: **35–33 (51.5% WR)**
  - Evolved highlights in `gen-011`: `search.promptBeamWidth: 6 -> 7`, `arenaWeight: 1.05 -> 1.151`, `chronitesFullRowAgePenalty: 8.5 -> 9.073`, `zalWeight: 1.0 -> 0.905`.

## Priority Next Milestones
1. **All-12-Deck Evolution (`--decks all`):** Train next generations across all 12 playtest decks so champions generalize without overfitting to 6 decks, plus add an ablation CLI mode (inspired by *Runes of Zun*).
2. **Phase 2 — 2-Ply Turn Sequencer:** Upgrade `hybridBot` from 1-ply rollout to a fast depth-2/beam turn sequencer so the bot plans multi-action lines (*play ramp/engine → trigger effect → attack*, *Bury Living → Reanimate payoff*, *Sorcerers MP conversion → draw → play*).
3. **Empirical `cardPriors.json` Fitting:** Automatically estimate per-card board/hand/mulligan priors from simulated game telemetry, seeded by `docs/AI_GUIDELINES.md`.
4. **Difficulty Profiles (`Easy / Normal / Strong`):** Orthogonal *rozo*-style dials (`valuationFlatness`, search depth/beam width, reply lookahead) selectable in `PlayLobby` (coordinate prop handoff with Track 4).
5. **Manager Coach Loops:** Periodically mine losing replays & dead-end telemetry (especially `Hand Destruction Sorcs` 41-turn stalemates, `Machines` mid-game scaling, `Arena` Crowd/Sideline/Headline timing, and `Gene Hunters` Absorb/Consume planning).

## Sync & Safety Reminder
- Coordinate with **Track 3 (Balance)** before/after card balance patches: never evolve against mid-flight balance edits; after a balance patch merges to `main`, pull `main` and start a new patch-tagged lineage baseline.
- Always run `npm.cmd run check` and stage only Track 1 files before committing.
