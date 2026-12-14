# Remnants TCG — Track Ownership Map & Branching Protocol

This repository (`c:\Users\udons\Documents\GitHub\remnants-test`) is organized into **5 dedicated Manager Tracks** so each conversation stays focused, clean, and non-conflicting while sharing one canonical codebase.

---

## 1. The Five Tracks & Strict Disjoint File Ownership

| Track | Conversation Title | Owned Paths (Write Scope) | Read-Only Inputs / Handoffs |
|---|---|---|---|
| **Track 1** | `Remnants [1] - Bot Lab & AI Evolution` | `src/sim/**`, `scripts/sim.ts`, `scripts/train-bots.ts`, `data/ai/**`, `docs/AI_GUIDELINES.md`, `docs/tracks/bot-lab/HANDOFF.md` | Reads `src/engine/`, `src/data/` (never edits card stats/rules) |
| **Track 2** | `Remnants [2] - Rules, Core Engine & Online 1v1` | `src/engine/**`, `worker/**`, `src/net/**`, `wrangler.jsonc`, `tsconfig.worker.json`, `worker-configuration.d.ts`, `docs/CANON_RULINGS.md`, `docs/tracks/rules-and-online/HANDOFF.md` | Receives engine-hook & `ReleaseFormatSpec` gating specs from Track 3 |
| **Track 3** | `Remnants [3] - Card Balance & Meta Lab` | `src/data/**`, `data/playtest-decks.csv`, `docs/balance/**`, `docs/tracks/balance/HANDOFF.md` | Runs `npm.cmd run sim` read-only; hands off mechanic/gating specs to Track 2 |
| **Track 4** | `Remnants [4] - Player UI, Readability & Polish` | `src/components/**`, `public/**`, `src/App.tsx`, `src/index.css`, `index.html`, `docs/tracks/ui-ux/HANDOFF.md` | Reads `src/engine/projection.ts`, `src/net/matchController.ts`, `src/sim/bots.ts` |
| **Track 5** | `Remnants [5] - Lore, Story Beats & Release Roadmap` | `docs/lore/**`, `docs/release/**`, `docs/tracks/lore-and-release/HANDOFF.md` | Reads `src/data/raw/seedTabs.json`, `public/`, `docs/balance/RELEASE_PLAN_DRAFT.md` |

### Shared Config Files (`AGENTS.md`, `package.json`, `vite.config.ts`, `tsconfig.json`)
- Treat shared root config files as **coordinator/explicit-approval only**. Check `git status --short` before touching them, and never bundle unrelated edits.

---

## 2. Keeping `main` Sane + Safe Parallel Work + Emergency Patches

Because all 4 tracks share a single Git repository, every Manager MUST follow this sync protocol:

1. **`main` Is Always Green & Deployable:**
   - Every commit on `main` must pass:
     ```powershell
     $env:PATH = "C:\Program Files\nodejs;$env:PATH"; npm.cmd run check; if ($LASTEXITCODE -eq 0) { npm.cmd run typecheck:worker }
     ```
   - Cloudflare production deploys (`npm.cmd run deploy`) always run from a clean, green `main`.
2. **Pre-Flight Check Before Every Edit:**
   - Run `git status --short` and `git branch --show-current` before modifying any file.
   - If another track has uncommitted edits in the working tree, **stop and tell the user** rather than mixing commits or colliding on files.
   - Stage **only your track's owned files** (`git add <explicit paths>`) — **never** `git add -A` or `git add .`.
3. **Track Branches & Periodic Sync to `main`:**
   - For multi-step work (or whenever another track might run concurrently), work on a track branch (e.g. `track/bot-lab`, `track/ui-polish`, `track/balance-patch-1`, or a separate `git worktree` if running two editing chats simultaneously).
   - At clean, verified checkpoints, merge back into `main` so every track periodically converges on one real `main`.
4. **Protecting Bot Lab from Mid-Run Balance Changes:**
   - **Track 3 (Balance)** MUST NEVER mutate `src/data/raw/seedTabs.json` or `data/playtest-decks.csv` directly on `main` while **Track 1 (Bot Lab)** is actively training/benchmarking a lineage!
   - Draft balance proposals in `docs/balance/` or on a `track/balance-*` branch first. Once approved by the user as a **Balance Patch Sync**, merge to `main`, then have Track 1 pull `main` and tag a fresh generation baseline against the new card data.
5. **Emergency Hotfix to `main` (On Command):**
   - If the user spots a critical bug during live playtesting and asks for an **emergency patch to `main`**:
     - If working tree is clean on `main`, apply the minimal surgical fix + regression test, run `npm.cmd run check` + `npm.cmd run typecheck:worker`, commit on `main`, and deploy (`npm.cmd run deploy`) if requested.
     - If working tree has an active track branch, stash or use a clean hotfix worktree off `main`, merge the hotfix to `main`, and let other tracks rebase/merge `main` at their next checkpoint.

---

## 3. Shared Project Guardrails (Inherited from `AGENTS.md`)

- **Zero card IDs** (`KG###`, `SR###`, `AR###`, `MC###`, `RA###`, `CN###`, `GH###`, `ZL###`) in `src/engine/*.ts` (including comments).
- **Zero `Math.random()` or `Date.now()`** in `src/engine/` or `src/sim/`. Preserve `state.fastSim`.
- **Zero `node:fs` / `node:path`** in `src/sim/**` or `src/net/**` (both are bundled into Vite browser / Cloudflare Workers!).
- **No card art preview / lightbox** inside `InlineCardDrawer.tsx`.
- **Delegate substantial work to subagents** with disjoint scopes, mandatory `NotificationTimeoutSeconds` on every non-daemon `run_command`, no multiline `npx.cmd tsx -e "..."` in PowerShell 5.1, and coordinator watchdog `schedule` timers (`180–300s`).
- **Update your track's `HANDOFF.md`** whenever a major milestone lands so fresh context stays accurate.
