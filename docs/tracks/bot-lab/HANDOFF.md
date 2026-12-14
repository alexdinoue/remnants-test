# Track 1 Handoff — Bot Lab & AI Evolution (`Remnants [1]`)

> **Read first:** `AGENTS.md`, `docs/tracks/README.md`, `docs/tracks/manager/HANDOFF.md` (for live peer Track IDs & Wave 1 Soft-Launch status), and `docs/AI_GUIDELINES.md`.

## Scope & File Ownership
- **Write scope (exclusive):**
  - `src/sim/**` (`src/sim/bots.ts`, `src/sim/legalActions.ts`, `src/sim/runner.ts`, `src/sim/ai/**`)
  - `scripts/sim.ts`, `scripts/train-bots.ts`
  - `data/ai/**` (`gen-*.json`, `champion.json`, `lineage.json`)
  - `docs/AI_GUIDELINES.md`, `docs/tracks/bot-lab/HANDOFF.md`
- **Do NOT edit:** `src/engine/**`, `src/data/**`, `src/components/**`, `worker/**`, `src/net/**`.
- **Browser-bundle guardrail:** NEVER import `node:fs` or `node:path` inside `src/sim/**` (`PlayerMatchView.tsx` and Cloudflare Workers import `src/sim/bots.ts` and `src/sim/legalActions.ts`!). Keep all file I/O inside `scripts/`.

## Current Game & AI Baseline (`Dec 14, 2026` — Wave 1 Soft Launch)
- **Live Release Context (Two-Ring Beta):**
  - *Remnants* is live in **Wave 1 Soft Launch** (`PUBLIC_BETA_FORMAT = 'wave1'`: `Kingdom`, `Sorcerers`, `Arena` — `90` playable cards, `19` strictly Wave-1-legal bundled decks), while the **Invite-Only Extended Beta Vault** (`format = 'full'`) unlocks all `8` factions (`270` playable cards, `82` zero-duplicate curated playtest decks led by `Core-16`).
  - Public Wave-1 newcomers play Solo vs. Bot against `DEFAULT_BOT_BRAIN` (`'champion'`) using both bundled Wave-1 decks and custom decks imported from `https://alexinoue.com/remnants/deck-builder/`.
- **Promoted Bot Lineage (`src/sim/bots.ts`, `src/sim/ai/genome.ts`):**
  - **`CHAMPION_GENOME` = `gen-043`** (`data/ai/champion.json`, Elo `1513.6+`, defended through `Gen-050..051` across `Core-16`), exposed alongside promoted checkpoints (`gen-042`, `gen-035`, `gen-032`, `gen-030`, `gen-022`, `gen-017`, `gen-011`, `gen-008`, `gen-006`, `gen-002`, `guideline` [`gen-001`], `baseline` [`gen-000`]) in `BOT_LAB_GENERATIONS`. Legacy non-Bot-Lab `heuristic` and `random` bots are retired from UI selectors.
- **Deck-Based Gameplans Architecture (`src/sim/ai/gameplan.ts`, `src/sim/ai/archetype.ts`, `src/sim/ai/hybridBot.ts`, `src/sim/ai/evaluateState.ts`, `src/sim/ai/factions.ts`):**
  1. **Dynamic 40-Card Introspector (`inferDeckGameplan`):** Zero hardcoded card IDs or deck slugs — classifies any bundled or custom-imported 40-card deck into `SWARM_COMBO_RUSH`, `RAMP_INEVITABILITY_SCALE`, `BURN_ARTILLERY_TEMPO`, `ATTRITION_PRISON_CONTROL`, or `GRAVEYARD_RECURSION_ENGINE` with estimated turn clocks and Turn-1 setup/engine/bomb tags.
  2. **5 Core Strategic Skills:**
     - *Skill 1 (`choosePackageMulligan`):* `2^N` package mulligan keeping Turn-1 setup & combo pairs (`Even Kingdom` double-level shells, low-starter `GH` `GHR01` Husks, `Arena` Crowd builders, `Reanimators` Bury+target, `Purity`+`VOID`) while shipping duplicate Uniques/late bombs.
     - *Skill 2 (Posture):* Dynamic `BEATDOWN`, `CONTROL_INEVITABILITY`, and `TWO_TURN_LETHAL_SETUP` pivots.
     - *Skill 3 (`DESPERATION` & Out-Digging):* Exact next-turn lethal projection (`-40.0` survival cliff) + unordered deck-multiset out-digging (strictly zero deck-order or hidden-hand peeking).
     - *Skill 4 (Whole-Turn Sequencing):* Positive-EV draw/tutors before irreversible MP/Husk conversions; triggered engines (`Keep`, `Chronite Prism`, `Beverage Distributor`, `Gene Converter`) before consumers.
     - *Skill 5 (Multi-Turn Conservation & Safety):* `Arena` multi-turn `Crowd Member` floating for `8C`/`12B` bombs (with own-turn unspendable Crowd evaporation pruning), reactive-only `Enshroud (Hand)`, `Master Animator` (`H >= 6`) first-play priority, `Machines` Stored Power banking, high-LV Kingdom payoff discard protection, and `-45.0` voluntary self-damage lethal guard.
  3. **Full Balance Patch 1 & 2 Tactical Sync:** `1-DMG` `Drone Cannon` + Priority #1 `Collector` targeting, `grantsPurityTokenPlay` continuous hook sync + dead-`LR0` rollout pruning on `Experiment: Chimera`, `Zal Merchant` Mode A/B + Chronites `[L2]` Future-face cheating, `Zal Arena` natural-first + enemy-vs-enemy pit duels, `Zal Monument` burn/loot gating, `Manipulate` Gain vs Force, `Lockdown` / `Numb` disruption, and `SRR01` `0`-MP active / strict Drain-threshold discipline.
  4. **Wave-1 Arena & Sorcerers Replay-Autopsy Coaching (`track/bot-wave1-arena`):**
     - *Arena (`factions.ts`, `hybridBot.ts`):* `ARR01` `2:1` Cheer↔Boo threshold conversion toward playable `5C/6C/8C/10B–12B` bombs + mood-interception self-burn guard (`Excite`/`Rile Crowd`); single-color `XC or XB` Crowd tap concentration (eliminating `1C + 1B` splits); playability/slot-cap/battle-killer filtering in `hasSpendableArenaTargetThisTurn`; own-turn self-reply Crowd tap restraint; lone-Front preservation under `Solo Champion` (no self-Sidelining Minion plays/Headlines); `Confident Combatant` `Arena [L4]` friendly-fire guard; `Encore Chant` `R (Use)` extra-Combat priority; `Halftime Show` reactive opponent-Combat fogging; `Give Prize` friendly-killer gating; and `Beverage Distributor` `D (Exh)` Back-row retreat + `"Tired"` Cheer combo scoring.
     - *Sorcerers (`factions.ts`, `hybridBot.ts`):* Monotonic `Overload` 4-stage lifecycle (`E (Obl)` recursion -> Hand -> Back -> `S (Exh)` Draw 2 even with non-empty spell hands, preventing Back-row clogs); `Reconstitute` `3-MP` pre-End loading & L3 draw-lock exemption so `E (Exh)` retrieves Oblivion spells reliably; exhausted pure-`(Exh)` anti-pre-park guard so `SORCERERS_GR_DISCARD_3MP_DRAW_1` always fires before parking MP onto an already-exhausted spell; transformed `Mimic` passive shield-MP valuation; and dual-mode `(Hand)` + `Back`-row repeatable `Drain` removal conservation (`Implode` never burned from `(Hand)` on `0-ATK` walls when `Back`-row `Drain` ceiling is online).

## Priority Next Milestones
1. **Wave-1 Soft-Launch & Custom-Deck Bot Quality:** Quickly fix any tactical blind spots reported from human Wave-1 (`KG · SR · AR`) Solo games or custom `alexinoue.com/remnants/deck-builder/` brews.
2. **Accessible Difficulty Dials (`Easy / Normal / Champion`) — When Requested:** Add orthogonal difficulty profiles (search depth/beam width, valuation noise, reply lookahead) layered cleanly on top of the strongest generalist brain rather than reviving legacy `heuristic`/`random` bots.
3. **Empirical `cardPriors.json` & Post-Patch Re-Evolution:** After any future Track 3 **Balance Patch Sync** merges to `main`, run `npm.cmd run train-bots -- --decks all --resume --rebenchmark` across the 82-deck (`Core-16` + `Wave-1`) catalog.

## Sync & Safety Reminder
- Never evolve against mid-flight Track 3 balance edits; coordinate via **Track 0 (`Remnants [0]`)**.
- Always run `npm.cmd run check` (`262/262` tests) and stage only Track 1 files before committing.
