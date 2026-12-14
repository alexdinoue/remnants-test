# Remnants TCG — Canon Lore Bible & Deferred Worldbuilding Notes (v2.1 — Core Canon Locked)

> **Track:** `Track 5 — Lore, Story Beats & Release Roadmap`  
> **Status:** **Part I Core Canon LOCKED IN (`Dec 14, 2026`)** per Alex sign-off; **Part II Open Details Deferred for Future Lore Pass**  
> **Companion Docs:** [STORY_BEAT_WAVE_OUTLINE.md](file:///c:/Users/udons/Documents/GitHub/remnants-test/docs/release/STORY_BEAT_WAVE_OUTLINE.md) · [PRODUCT_AND_RELEASE_STRATEGY.md](file:///c:/Users/udons/Documents/GitHub/remnants-test/docs/release/PRODUCT_AND_RELEASE_STRATEGY.md)

---

## Visual Canon Guardrail (LOCKED)

- **Prototype Card Art Is Non-Canon:** The two-tone vector icons in `public/cards/*.png` are **placeholder/composite prototype illustrations** (often kitbashed, especially for `Gene Hunters`) and must **never** be treated as literal world canon.
- **What *Is* Canonical:** Designer lore statements below, card names, card mechanics, faction rules/keywords, spreadsheet text (`seedTabs.json`), `Style Standards` faction hex colors, and `Zal`'s inverted dark-grey-on-white frame with no Loyalty crest.

---

## Part I — LOCKED CANON (`Dec 14, 2026`)

### 1. Cosmology, The Ancient Rebellion & The Meaning of *"Remnants"*

1. **Parallel Universes Linked Through the Central Zal Hub:**
   - Each faction hails from its **own parallel universe/realm**, all once connected through—and ruled, tinkered with, altered, or created by—the **central Zal realm**.
   - **More Unopened Realms Exist:** The Zal controlled **more factions/realms than the seven seen in Set 1**; those unopened realms remain sealed off for now, naturally supporting future expansions.
2. **The Rebellion & The Great Cutoff (`1,000–10,000+` Years Ago):**
   - At least a millennium—and perhaps **10,000 years**—ago, the subject realms overthrew the Zal in a **rebellion**, severing the pathways between the universes and the central Zal hub.
   - Across millennia of isolation, each universe developed its own independent society and **its own baseline for what is "normal."**
3. **Rediscovering the Hub (`"Remnants"`):**
   - Something eventually triggered the way back open—**likely starting from the `Kingdom`'s realm**.
   - Realms that found their way into the central hub discovered the silent, abandoned cities and relics left behind—the **"Remnants"** of the Zal Empire—and began uncovering fragments of their forgotten past.
4. **Cross-Realm Wars & Who Players Are:**
   - Factions soon discovered their magic could flow not only into the central Zal hub, **but directly into one another's realms**, sparking wars where realms annexed regions of rival universes.
   - **Players** are **avatars of the realms / leaders commanding armies**, especially in **`Invasion Mode`** (the slightly more canon game mode simulating multi-battle territorial conquest and **`Prize`** capture until a rival realm can no longer field a `40`-card force).
5. **The Return of Zal (Set 1 Finale):**
   - After eras of inter-realm rivalry and conquest, **the Zal begin waking up from within their abandoned cities** in the central hub and move to **reclaim all the realms**.

---

### 2. Metaphysics of Magic, Loyalty & Zal Authority (LOCKED)

| Core Game System | Locked In-Universe Meaning |
| :--- | :--- |
| **`Loyalty (1–4)` & Faction Rules** | Every realm has its own local laws of magic. **The deeper an army marches into another realm, the less of its own magic it can bring and the more it must fight under that realm's rules.** Bringing forces and connecting your realm allows mixing in proportion to the **concentration** of who is present (`L1 [Friendly]` → `L2 [Alliance]` → `L3 [Dedicated]` → `L4 [Fully Loyal]`). |
| **Dynamic `L0` Rule Unlocking** | Holding or stealing even a single foreign card or resource component introduces a trace `L0` presence of that realm's magic until Game End. |
| **`Void Cards`** | Cards brought without legal Loyalty lack sufficient connection to their home realm's magic and arrive as muted, inert blanks (`Void Cards`). |
| **Muting Inside the Central Zal Realm** | Under Zal's rule, **all factions were subservient and often muted of their powers** in the central Zal realm—reflected directly on `ZL017 Zal Monolith`, `ZL028 Outlaw`, `ZL030 Manipulate`, and `ZL003 Experiment: Purity`. |
| **Why `Zal` Has No Faction Rules & Costs `Tax (T)`** | Because the Zal ruled over all realms from the central hub, Zal cards need no faction-specific rules or Loyalty points to function in *any* realm (`ZLR01`), penalize pure `L4` devotion (`-1` starting draw), and carry higher **`Tax (T)`** costs reflecting their ancient status as overlords over divided realms. |

---

### 3. Tone & Narrative Direction (LOCKED)

- **Core Narrative Tone:** **Serious mythic with wry dry-wit flashes** for the overarching world and story beats.
- **Card-Level Flexibility & Realm Baselines:** Individual cards can be softer or lighter in tone, because **every parallel universe has its own baseline for "normal"** (e.g., `Arena` having theatrical or silly elements like `Halftime Show`, `Beverage Distributor`, or `Send in the Clowns` is simply *normal life* inside Arena's universe).

---

### 4. Locked Faction Origins & Canon Card Clarifications

The Zal had full control over the factions and constantly tinkered with and experimented on the connected realms:

- **`Kingdom` (`#7A6867` Gray · Wave 1):** Likely **learned their structured magic and building/fortification skills from the Zal**; likely the first realm to reopen the way to the central hub.
- **`Sorcerers` (`#920E1B` Scarlet · Wave 1):** Likely **biologically related to the Zal**, wielding innate particle-to-`MP` conversion and `Oblivion` manipulation.
- **`Arena` (`#D3411E` Deep Orange · Wave 1):** A realm **made or repurposed by the Zal to entertain themselves by pitting the factions against each other**, which kept running bloodsport spectacles as its entire culture after the Cutoff.
- **`Machines` (`#10423A` Dark Cyan · Wave 2):** **Created by the Zal before the Cutoff** (*"an automated population fueled by arcane rocks and flowing water"*); first faction designed by Alex, currently **running themselves** (`0` `Unique` cards).
- **`Reanimators` (`#663416` Brown · Wave 3):** Likely a **cult devoted to the Zal, originating as a branch of the `Sorcerers`** (`Bury`, `Reanimate`, `Return`, `Living`).
  - *Locked Card Notes:* **`RA020 Lonely Visage`** is technically *Living* in lore (kept textless for gameplay balance) and is a **minor creature**, not a major plot figure; its `Bury` cost (`B1`, formerly `B6` when Bury milled from deck) represents the number of people it buried. **`RA018 Altar of Desire`** is simply a dangerous artifact made by a Reanimator in that universe, not tied to an external deity.
- **`Gene Hunters` (`#92388A` Bright Purple · Wave 4):** Likely **biological experiments conducted by the Zal themselves**. Intentionally have **no `[L2]` and no `[L4]` faction rules** because they are about taking in *everything* and reject being a "pure" faction.
- **`Chronites` (`#3A101E` Dark Purple · Wave 5):** **Rock/crystal bird-angel creatures of time and space** (`Past // Future`, `CN`, `DUR`, `Age`/`Revert`, `Herald`), likely inhabiting **their own created pocket dimensions** rather than a conventional native universe.
  - *Locked Card Note:* **`CN030 Tachyonite` (`Future`, `num:00229`) // `CN029 Etinoyhcat` (`Past`, `num:00230`)** is a paradoxical `SPD 4` "going backwards in time" creature referencing theoretical tachyon particles (swapped in print `num` order while `Past` remains the default off-field face).
- **`Zal` (`#FFFFFF` White / `#3B3939` Dark Grey · Wave 6 Set 1 Finale):** **The Old Empire**, waking from their abandoned hub cities to reclaim all realms.
  - *Locked Card & Design Notes:* **`ZL003 Experiment: Purity`** canonically fits both `0-Loyalty` (`2/2`) and `1/1/1/1` (`1/1`) multi-faction decks. Across `ZL001–030`, **many of the other factions' abilities exist in Zal in a more basic, ancestral form** (`Zal Barracks` `1/2` summons & discard recursion, `Zal Home` `+1/+1` slots, `Zal Generator` deck-to-Back-spell fuel & `-1` cost discount, `Zal Arena` forced duels, `Zal Teleporter` slot-shifting, `Acquire` theft, `Mirror`/`Chimera` synthesis, `Tax` hand-discards + `DUR` clocks + `Zal Cell`/`Zal Eraser`).
- **Inter-Faction Dynamics (`9f`):** Factions vary sharply in diplomacy—some naturally get along while others deeply hate each other, setting up both kindred coalitions and tense survival pacts in **Set 2 (`"Alliance"` Dual-Faction Era)**.

---

## Part II — Deferred Questions Parked for a Later Lore Pass

*(Per Alex's direction on Dec 14, 2026: "Generally speaking they seem good... we'll solve the remaining questions later." Parked below as working options without locking prematurely.)*

1. **Exact `Chronites` Origin & Allegiance Nuance:** Finalize whether Chronites hatched from the crystallized dimensional rift of the 10,000-year Cutoff, existed outside the realms before Zal siphoned them, or guarded Zal's temporal stasis seals—and how directly they aid the other factions once Zal wakes up.
2. **Exact Mechanism of Realm-Rewriting (`9c`):** Finalize how prolonged force concentration permanently rewrites one universe's territory into another's (and births permanent Set 2 `"Alliance"` dual-realm borderlands).
3. **Specific Faction Friendship & Hatred Pairings (`9f`):** Lock the canonical alliance/rivalry chart (e.g., `Sorcerers` vs. `Reanimators` schism, `Kingdom`/`Machines` vs. `Gene Hunters`, `Kingdom + Sorcerers` / `Kingdom + Arena` / `Chronites` pacts) ahead of Wave 1 Codex & Set 2 `"Alliance"` card design.
