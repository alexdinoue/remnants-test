# Remnants TCG — Official Release Plan, Card/Rule Gating Spec & Alliance Roadmap (LOCKED IN)

> **Status:** **Locked In (`Dec 14, 2026`)** per Designer Direction.
> **Locked Pillars:**
> 1. **Wave 1 Launch Triad:** **`Kingdom` + `Sorcerers` + `Arena`** (`90` playable cards + `6` faction Rules/Keywords cards + core game rules), while internal balancing continues holistically across all `8` Set 1 factions (`270` cards).
> 2. **Story-Beat Wave Cadence:** Subsequent non-Zal factions release one wave at a time, each accompanied by dedicated **story beats / lore events**.
> 3. **Zal Finale:** **`Zal`** is the **final release** of Set 1 (`0-Loyalty`, `T` faction-count taxes, `Void Cards`, and the three `Unique All` `Experiments`).
> 4. **Post-Zal `"Alliance"` Era:** Following Zal, release **`"Alliance"` cards that belong to two factions at once**, paired with story beats depicting cross-faction pacts.
> 5. **Dedicated `Track 5` (`Remnants [5] - Lore, Story Beats & Release Roadmap`):** Owns `docs/lore/**`, `docs/release/**`, and `docs/tracks/lore-and-release/HANDOFF.md`.

---

## 1. Locked Story-Beat Release Cadence (Set 1 → Set 2 `"Alliance"`)

```mermaid
flowchart LR
  W1["Wave 1: Prologue — The Hub Reopens<br/>Kingdom · Sorcerers · Arena<br/>(90 Cards)"] --> W2["Wave 2: Act II — The Self-Running Forge<br/>+ Machines<br/>(120 Cards)"]
  W2 --> W3["Wave 3: Act III — Cult of the Undying Crown<br/>+ Reanimators<br/>(150 Cards)"]
  W3 --> W4["Wave 4: Act IV — The Escaped Menagerie<br/>+ Gene Hunters<br/>(180 Cards)"]
  W4 --> W5["Wave 5: Act V — Wings in Folded Time<br/>+ Chronites<br/>(240 Rows / 210 Physical)"]
  W5 --> W6["Wave 6: Set 1 Finale — The Old Masters Wake<br/>+ Zal<br/>(270 Cards)"]
  W6 --> W7["Wave 7+: Set 2 Era — Merged Frontiers<br/>Alliance (Dual-Faction Cards)"]
```

*(Synced with `Track 5` v2 Designer Headcanon Lock-In: **`Wave 2: Machines` → `Wave 3: Reanimators`** honors Designer preference for introducing Machines first and fits the Central Zal Hub story arc—explorers in the reopened hub trip Zal's self-running Machines in Wave 2, which the Zal-venerating Reanimator cult interprets as their `Ominous Sign` in Wave 3, followed by `Gene Hunters` → `Chronites` → `Zal Finale` → `"Alliance"`.)*

### Why Starting With **`Kingdom` + `Sorcerers` + `Arena`** (`Wave 1`) Works So Well
1. **Cleanest Mechanical Onboarding (`3` Intuitive Resource Archetypes):**
   - **Kingdom (`LV` + `Pay` + `Shelter`):** Natural turn-by-turn level progression and formation positioning.
   - **Sorcerers (`MP` + `Drain` + `OBX` + Spells):** Any hand/board card converts into facedown `MP`, teaching Remnants' signature "cards-as-resources" loop and Reply-speed spell interaction.
   - **Arena (`Cheers` + `Boos` + `Sideline`/`Headline` + `Crowd Members`):** Combat-driven momentum and facedown `Crowd Member` resource floating.
   - Zero Day-1 exposure to double-faced `Past // Future` cards (`Chronites`), multi-stack `Gene` inheritance (`Gene Hunters`), `2-hand-play` caps (`Reanimators`), or `Void Cards` / `T` taxes (`Zal`).
2. **Rich Day-1 Deckbuilding (`9` Distinct Archetypes Out of Just `90` Cards):**
   - **3 Pure `L4` Pillars:** `Even Kingdom (Wave 1 Palisade)`, `15-Spell / Minion / Enshroud Sorcerers L4`, and `Solo Champion / Ramp Arena L4`.
   - **3 Symmetric `L2/L2` Hybrids:** `SR2/KG2 Spell-Artillery` (`Wizard [L2] Pay 1` cross-paying spells!), `SR2/AR2 Maneater & Conjure Control`, and `KG2/AR2 Keep & Comeback Champ Vanilla Pit`.
   - **6 Asymmetric `L3/L1` Hybrids:** Led by `AR3/KG1 Agro Arena Kingdom`, `SR3/KG1 Palisade & Mana Battery`, `KG3/SR1 Noble, Cavalry & Deconstructor`, and `AR3/SR1 Solo Champion & Overload`.

---

## 2. Card & Dynamic Rule Gating Specification (`Wave 1` → `Wave 7+`)

Because Remnants features **dynamic `LR0` Faction Rule unlocking** (`Loyalty #3`) and **cross-faction `L0` deck splashing** (`Loyalty #2`), staging releases requires gating **both Cards AND Faction Rules** cleanly without bifurcating `seedTabs.json`:

### A. Single Canonical Data Source (`seedTabs.json`) + Declarative `ReleaseFormatSpec`
- Keep all `270` Set 1 cards (and future `"Alliance"` cards tagged with `setId: 'ALLIANCE'`) inside `seedTabs.json` and `src/engine/cards/` so internal balance sims, unit tests, and `?admin=1` / localhost dev tools can always test `"Full Set 1"` or any future wave.
- Define a canonical **`RELEASE_FORMATS`** registry (`src/engine/releaseFormats.ts`, owned by Track 2):
  ```ts
  export interface ReleaseFormatSpec {
    id: string; // e.g. 'wave-1-launch', 'wave-6-full-set-1', 'wave-7-alliance'
    wave: number;
    label: string;
    allowedFactions: readonly NonZalFactionId[]; // Wave 1: ['Kingdom', 'Sorcerers', 'Arena']
    allowZal: boolean;                           // false until Wave 6
    allowedSets: readonly ('SET1' | 'ALLIANCE')[];
  }
  ```

### B. The 5 Gating Enforcement Points (Card + Rule Gating)
1. **Deck-Builder & `validateDeck` Card/Loyalty Gating (`src/engine/decks.ts`, `src/components/`):**
   - Reject `deck.loyalty[f] > 0` for any faction `f` not in `format.allowedFactions`, and reject `deck.usesZal === true` when `!format.allowZal`.
   - **Strict Unreleased `L0` & `Void` Card Block:** Reject *every* card whose faction is outside `format.allowedFactions` (or `Zal` when `!format.allowZal`, or `card.setId` outside `format.allowedSets`) — **even if `card.loyaltyLevel === 0` or `allowVoidCards` is true**. (For example, `GH028 Rotting Refuse` and `RA020 Lonely Visage` cannot be splashed in Wave 1!)
2. **In-Match Dynamic Faction-Rule Gating (`src/engine/factionAccess.ts` & Rules Reference UI):**
   - Gate `hasFactionAccess` / `getAvailableRuleActions` by `state.activeFormat` (when set) so unreleased factions' `LR0` rules never appear in the Rules Reference drawer, HUD resource bars (`Material`/`Power`, `CN`, `Bury` cap, `Husk` actions), or faction-naming prompts (`ZL028 Outlaw` once Zal releases only lists released factions).
   - **Clean Wave-1 HUD:** In Wave 1 (`Kingdom + Sorcerers + Arena`), players only see `LV`, `MP`, and `Cheers/Boos` HUD elements and only browse the `3` released faction rulebooks (`KGR01–02`, `SRR01–02`, `ARR01–02`) alongside General Rules!
3. **Bundled Playtest & Bot Opponent Filtering (`src/data/playtestDecks.ts`, `DeckSelectorPicker.tsx`):**
   - Filter bundled playtest decks automatically by `isDeckLegalInFormat(deck, format)` so Wave 1 players see only `100%` `{Kingdom, Sorcerers, Arena}`-legal Opponent / Starter / Playtest lists (while `?admin=1` / localhost adds a format dropdown to switch between `Wave 1 (KG·SR·AR)` through `Full Set 1 (All 8 Factions)`).
4. **Online 1v1 Server-Side Room Gating (`worker/` / `MatchRoomDO`):**
   - Store `formatId` on `MatchRoomDO` (defaulting to the current live public wave; selectable in custom/admin rooms) and run `validateDeck(deck, catalog, { format })` server-side before accepting `SUBMIT_DECK` / `SET_READY`.
5. **Story-Beat Unlock Hooks (`docs/lore/**` → `src/components/`):**
   - Each `ReleaseFormatSpec` links to a story-beat metadata slug (`storyChapterId`) authored by **Track 5** so the client can surface lore chapters, faction intro codex entries, and release banners as each wave unlocks.

---

## 3. Post-Zal `"Alliance"` Dual-Faction Concept (Locked Architectural Pillar)

- **Core Fantasy & Mechanic:** Cards that **belong to two non-Zal factions simultaneously** (e.g., `Kingdom + Sorcerers`, `Arena + Reanimators`, `Machines + Gene Hunters`), representing formal post-Zal faction pacts.
- **Engine Readiness (Verified with Track 2):**
  - `cardHasFaction(card, faction)` / `instHasFaction(inst, faction)` already abstract faction membership across `src/engine/`.
  - `parseCardCost` already parses hybrid multi-resource cost strings (e.g., `"LV3 2MP"`, `"1M 2C"`, `"2MP B1"`).
  - `ZL002 Experiment: Chimera` already uses Kuhn's bipartite matching (`"each card can only count for 1 faction"`), so dual-faction `"Alliance"` cards work seamlessly with `Chimera` out of the box!
- **7 Design Knobs to Finalize Before First `"Alliance"` Card Batch (Track 2 + Track 5 + Designer):**
  1. **Loyalty Requirement:** Symmetric `AND` (`A ≥ L` AND `B ≥ L`, capping at `L2/L2` in a 4-Loyalty system), explicit split tiers (`KG L2 + SR L1`), or `OR` (`A ≥ L` OR `B ≥ L`), plus whether 1 `{A, B}` card satisfies `Deck Rules #3` (`≥ 1 card per declared faction`) for both `A` and `B`.
  2. **`L0` Dual-Rule Unlock:** Holding/controlling an `{A, B}` card unlocks `LR0` rules for *both* `A` and `B` — decide whether `L0` Alliance cards exist or if Alliance cards start at `L1/L1`+.
  3. **`Arena + X` (`ARR01`):** Counts toward Arena's `1` (`L1–L2`) / `3` (`L3–L4`) active Front cap, enters unexhausted at `Arena [L2]`, and takes `0` Back slots in Back.
  4. **`Reanimators + X` (`RAR01`):** Counts toward the `2` Reanimators hand-plays/turn cap; does not auto-gain `[L2]` `"non-Reanimators"` `Living` unless `Living` is printed on the card.
  5. **`Kingdom + X` (`KGR01`) `Pay`:** `[L0]` `Pay` reduces `LV` while `[L2]` `Pay` reduces all cost components on hybrid costs like `"LV3 2P"`.
  6. **`Chronites + X` (`CNR01`):** Decide per-card or set-wide between single-faced (`linkedCardId: null`, destroyed normally at `0 DUR`) vs double-faced `Past // Future`.
  7. **`"Different Faction"` Checks (`GH017` / `GH025`):** Disjoint (`neither A nor B`) vs non-identical.

---

## 4. Five-Track Ownership Map

| Track | Conversation Title | Owned Write Scope | Primary Responsibility |
| :--- | :--- | :--- | :--- |
| **Track 1** | `Remnants [1] - Bot Lab & AI Evolution` | `src/sim/**`, `scripts/sim.ts`, `scripts/train-bots.ts`, `data/ai/**`, `docs/AI_GUIDELINES.md`, `docs/tracks/bot-lab/HANDOFF.md` | **Deck-Based Gameplan AI (`gameplan.ts`)**, mulligan/turn/multi-turn/desperation planning, and wave/meta bot evolution |
| **Track 2** | `Remnants [2] - Rules, Core Engine & Online 1v1` | `src/engine/**`, `worker/**`, `src/net/**`, `wrangler.jsonc`, `docs/CANON_RULINGS.md`, `docs/tracks/rules-and-online/HANDOFF.md` | `ReleaseFormatSpec` card & rule gating, `"Alliance"` dual-faction rules/hooks, and 1v1 multiplayer |
| **Track 3** | `Remnants [3] - Card Balance & Meta Lab` | `src/data/**`, `data/playtest-decks.csv`, `docs/balance/**`, `docs/tracks/balance/HANDOFF.md` | Holistic 8-faction + Wave-1 (`KG+SR+AR`) sub-meta balance, `Core-16` & 80-deck catalog curation, Bot Lab replay coaching |
| **Track 4** | `Remnants [4] - Player UI, Readability & Polish` | `src/components/**`, `public/**`, `src/App.tsx`, `src/index.css`, `index.html`, `docs/tracks/ui-ux/HANDOFF.md` | Wave-gated HUD/rules/deck-builder presentation, story-beat UI codex, and dual-faction `"Alliance"` card frames |
| **Track 5** | `Remnants [5] - Lore, Story Beats & Release Roadmap` | `docs/lore/**`, `docs/release/**`, `docs/tracks/lore-and-release/HANDOFF.md` | Canon lore excavation & bible, faction histories, Wave 1 → Zal → `"Alliance"` story beats, and card flavor briefs |
