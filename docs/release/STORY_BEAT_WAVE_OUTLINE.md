# Remnants TCG — Story-Beat & Release Wave Outline (Set 1 → `"Alliance"`)

> **Track:** `Track 5 — Lore, Story Beats & Release Roadmap`  
> **Status:** Draft v1 (Aligned to `docs/balance/RELEASE_PLAN_DRAFT.md` Locked Release Cadence)  
> **Companion Doc:** [LORE_BIBLE_AND_IMPLICATIONS_DRAFT.md](file:///c:/Users/udons/Documents/GitHub/remnants-test/docs/lore/LORE_BIBLE_AND_IMPLICATIONS_DRAFT.md)

---

## 1. Locked Structural Spine & Narrative Arc

Per Alex's locked release architecture:
1. **Holistic Set 1 Balancing (`8` Factions, `270` Playable Cards + `16` Rules/Keywords Cards)** runs across the entire card pool internally, while public content rolls out in **story-driven waves**.
2. **Wave 1 Launch Triad:** **`Kingdom` + `Sorcerers` + `Arena`** (`90` playable cards + `6` Rules/Keywords cards + Prologue).
3. **Episodic Non-Zal Faction Waves:** `Reanimators`, `Machines`, `Gene Hunters`, and `Chronites` release one wave at a time with dedicated story beats.
4. **Set 1 Finale:** **`Zal`** releases **last** in Set 1 (`30` playable cards + `ZLR01–02` + `ZLB01` + Set 1 Finale).
5. **Post-Zal Set 2 Era (`"Alliance"`):** Dual-faction `"Alliance"` cards belonging to two non-Zal factions simultaneously, paired with story beats depicting formal inter-faction pacts.

```mermaid
flowchart LR
  W1["Wave 1: Prologue — The Broken Crowns<br/>Kingdom · Sorcerers · Arena (90 Cards)"] --> W2["Wave 2: Act II — What Sleeps Beneath<br/>+ Reanimators (120 Cards)"]
  W2 --> W3["Wave 3: Act III — The Automated Relics<br/>+ Machines (150 Cards)"]
  W3 --> W4["Wave 4: Act IV — The Assimilation Plague<br/>+ Gene Hunters (180 Cards)"]
  W4 --> W5["Wave 5: Act V — The Shattered Clock<br/>+ Chronites (210 Physical / 240 Rows)"]
  W5 --> W6["Wave 6: Set 1 Finale — Return of the Old Empire<br/>+ Zal (270 Cards)"]
  W6 --> W7["Wave 7+: Set 2 Era — Covenants of Steel & Ash<br/>Alliance Dual-Faction Cards"]
```

---

## 2. Wave-by-Wave Story Beats, Mechanical Parallels & UI Codex Slugs

*(Suggested `storyChapterId` slugs align with `ReleaseFormatSpec` gating hooks described in `docs/balance/RELEASE_PLAN_DRAFT.md` §2.B.5.)*

### Wave 1 (`storyChapterId: 'prologue-broken-crowns'`) — **The Broken Crowns**
- **Unlocked Roster (`90` Playable + `6` Rules):** `Kingdom` (`KG001–030`), `Sorcerers` (`SR001–030`), `Arena` (`AR001–030`).
- **In-World Premise (Canon Grounding):** The Old Zal Empire has collapsed. Three immediate surface powers fight over the fractured borderlands (`Welcome to Remnants` + `Invasion Mode`):
  - **`Kingdom` (Order by Law & Stone):** Rebuilding feudal hierarchy (`LV1 Peasant` up to `LV8 Castle` and `LV9 Firestorm`), though cracks already show (`KG016 Noble` sacrificing `LV` to dodge blades; `KG017 Mercenary` demanding `LV` regression to stay alive; `KG011 Keep` empowering nameless textless commoners).
  - **`Arena` (Order by Spectacle):** Turning the ruins of imperial gladiator pits into an institutionalized bloodsport league (`Cheers` & `Boos`, `Event Organizer`, `Beverage Distributor`, `Fan Favorite`, `Comeback Champ`, `Halftime Show`, `Desperation Dinosaur`). Even `AR027 Give Prize` previews the harsh law of the Remnants: survivors take home permanent rewards.
  - **`Sorcerers` (Order by Dissolution):** Rejecting both crown and arena, turning matter, spells, and even allies into pure `MP` (`SR001 Assistant`, `SR003 Mana Battery`, `SR007 Immortal Construct`)—while quietly opening fissures into **`Oblivion`** (`SR026 Void Anchor`, `SR027 Enshroud`, `SR028 Reconstitute`, `SR029 Mana Destruction`).
- **Day-1 Hybrid Narrative Pairings (3 `L2/L2` & 6 `L3/L1` Story Threads):**
  - `Kingdom + Sorcerers`: Royal war-mages (`KG018 Wizard` / `KG022 Mage`) trading medieval levies for particle-mana artillery.
  - `Kingdom + Arena`: Chivalric border tourneys (`KG011 Keep` / `AR015 Comeback Champ`) where commoners win glory in the ring.
  - `Sorcerers + Arena`: Blood-ritual arenas (`SR012 Starved Wraith` / `AR012 Maneater`) feeding off crowd casualties.
- **Cliffhanger Into Wave 2:** Every battle leaves behind corpses, and `SR026 Void Anchor` stops discards from resting quietly—something beneath the battlefield is listening.

---

### Wave 2 (`storyChapterId: 'act-2-what-sleeps-beneath'`) — **What Sleeps Beneath (`+ Reanimators`)**
- **Unlocked Roster (`+30` -> `120` Playable):** `Reanimators` (`RA001–030`, `RAR01–02`, `RAB01`).
- **Story Beat:** Endless skirmishes between Kingdom, Arena, and Sorcerers saturate the earth with fallen soldiers. From beneath `Desecrated Grounds` (`RA028`), the **Reanimators** open the necropolis—not as mindless monsters, but as *"necromancers who subvert death, treating the graveyard as a perfectly organized armory."*
  - **The Living & The Returned:** Living tenders (`RA003 Gravedigger`, `RA004 Tired Mason`, `RA008 Acolyte`, `RA015 Cursed Ritualist`, `RA023 Nosy Neighbor`, `RA024 Raving Madman`, and the silent living watcher `RA020 Lonely Visage`) tend ancient tombs alongside unliving legions (`RA013 Ancient Archer`, `RA010 Skeletal Scholar`, `RA025 Embalmed King`, `RA002 Master Animator`).
  - **Cross-Faction Shockwaves:**
    - `Kingdom` recognizes its own dead (`KG028 Archer` mirrored by `RA013 Ancient Archer`; `KG020 Scholar` mirrored by `RA010 Skeletal Scholar`).
    - `Arena` meets `RA009 Soul Arena`, where destroyed gladiators don't just earn Cheers/Boos—their souls are harvested back to the top of the deck! Meanwhile `AR022 Beverage Distributor` unexpectedly refreshes `RA004 Tired Mason`.
    - `Reanimators [L2]` spreads **`Living`** to foreign mercenaries, while `[L3]` steals opponents' Buried dead and `RA018 Altar of Desire` tempts desperate warlords with a `2`-turn immortality pact (`HP = 15` -> sudden death at `0 DUR`).
- **Cliffhanger Into Wave 3:** Digging deeper beneath the graves and ancient foundations (`RA007 Animated Foundation`), tomb-builders strike cold metal corridors, humming pylons, and dormant nuclear vaults.

> **Swappable Wave 2/3 Note (for Alex):** As noted in `RELEASE_PLAN_DRAFT.md`, `Reanimators` (Wave 2) and `Machines` (Wave 3) can swap positions cleanly if you prefer **Technological Escalation -> Necromantic Fallout** (`Machines` industrializes and irradiates the battlefield with `MC028 Nuclear Plant` / `MC026 Destruction Protocol`, triggering `Reanimators` in Wave 3) instead of **War Dead -> Buried Relics** (`Reanimators` -> `Machines`). Keeping `Reanimators` -> `Machines` matches the current `RELEASE_PLAN_DRAFT.md` flowchart and gently introduces Discard/Hand manipulation before `Machines`' dual `M/P` economy + infinite `Drone` geometry.

---

### Wave 3 (`storyChapterId: 'act-3-iron-awakening'`) — **The Automated Relics (`+ Machines`)**
- **Unlocked Roster (`+30` -> `150` Playable):** `Machines` (`MC001–030`, `MCR01–02`, `MCB01`).
- **Story Beat:** Fueled by *"arcane rocks and flowing water"*, an *"automated population"* (`Machines`) comes online across the Remnants—shattering the illusion that this world was merely medieval fantasy.
  - **The Creeping Grid:** `MC008 Resource Hub`, `MC021 Pylon`, and `MC022 Command Expansion` terraform battlefields into power grids. `MC010 Infiltrator` (CCTV cameras) embeds itself directly inside rival backlines, while infinite `1/1 Drones` swarm past traditional 5-slot borders.
  - **Escalating Warfare:** `MC028 Nuclear Plant` threatens mutually assured fallout (`1` damage to *everything* from the Discard if destroyed), and `MC024 Oblivion Virus` reveals that **Machines** can weaponize the same `Oblivion` void Sorcerers thought belonged solely to arcane casters.
  - **The Central Mystery:** Machines have **zero `Unique` individuals** and shrink controller hand size at `[L3]` (`7 -> 5`)—implying their creators disappeared long ago, leaving autonomous `Protocols` (`MC020`, `MC026`) executing old orders forever.
- **Cliffhanger Into Wave 4:** Machine radiation, toxic industrial waste, and sealed underground containment bunkers crack open—and something hungry adapts inside the runoff.

---

### Wave 4 (`storyChapterId: 'act-4-assimilation-plague'`) — **The Assimilation Plague (`+ Gene Hunters`)**
- **Unlocked Roster (`+30` -> `180` Playable):** `Gene Hunters` (`GH001–030`, `GHR01–02`, `GHB01`).
- **Story Beat:** Nomadic bio-engineers and mutated predators emerge from the wasteland (`GH028 Rotting Refuse`, `GH030 Bio Gel`, `GH015 Roaming Researcher` microscopes, `GH013 Gene Converter` bioreactors).
  - **Rejection of Borders & Purity:** Carrying **no `[L2]` and no `[L4]` Faction Rules** (confirmed lore: they reject pure faction dogma to take everything in), Gene Hunters convert every fallen warrior, drone, spell, and building into crawling `HySpell`/`HyBuilding` organisms (`Husks`) and `Absorb` them into chimeric apex beasts (`GH006 Jelleagle`, `GH018 Raptortoise`, `GH019 Queen Beever`, `GH007 Ultimate Lifeform`).
  - **Cross-Faction Dread:** No faction is safe from assimilation (`GH017 Gene Vault` & `GH025 Crazed Repurposer` strip traits from rival realms; `GH013 Gene Converter` heals when playing *stolen opponent-owned cards*; `GH011 Adapted Virus` echoes `MC024 Oblivion Virus`).
- **Cliffhanger Into Wave 5:** Between `Oblivion Virus`, `Mana Destruction`, `Altar of Desire`, and `Ultimate Lifeform`, the fabric of the Remnants strains past breaking—and time itself starts tearing open.

---

### Wave 5 (`storyChapterId: 'act-5-shattered-timeline'`) — **The Shattered Clock (`+ Chronites`)**
- **Unlocked Roster (`+30` Physical / `60` Double-Faced Rows -> `210` Physical / `240` Rows):** `Chronites` (`CN001–060`, `CNR01–02`; no card back).
- **Story Beat:** The battlefield literally shifts axes: Front and Back collapse into **`Future` and `Past`**, revealing the **Chronites**—time-weavers who have been quietly watching (or causing?) the fracturing of reality.
  - **The Price of Action:** Chronites burn cards from hand (`CN`)—erasing potential futures to act in the present—while every creature and building ticks down its `DUR` clock toward unavoidable transformation (`Age` / `Revert`).
  - **Tragedy & Warning Inside the Timeline:**
    - Young idealists fracture into haunted elders (`CN009 Unwieldy Disciple -> CN010 Master Chronomancer`, `CN049 Eager Chronicler -> CN050 Weary Librarian`, `CN005 Temporal Guidestone -> CN006 Broken Guidestone`, `CN023 Planar Hopper -> CN024 Planar Wraith`).
    - **`CN037 Chronite Guide -> CN038 Chronite Commander`** unfolds from a single disembodied reaching talon in the Past into the commanding winged figure in the Future.
    - **`CN045 Taunting Chronite -> CN046 Converting Chronite`** purges all non-Chronites and stolen outsiders from the Future (`S (Auto)`).
    - **`CN030 Tachyonite -> CN029 Etinoyhcat`** (`SPD: 4`, reversed in card numbering!) tears *backward* from the Future into the Past—a tachyonic warning or paradox heralding an approaching eclipse.
    - **`CN025 Dimension Weaver -> CN026 Dimension Eraser`** pulls entire `Oblivion` and `Banishment` zones onto the field.
- **Cliffhanger Into Wave 6 (Set 1 Finale):** As `CN055 Expand -> CN056 Collapse` deletes board slots from existence and `Chronite Capsule` cracks open into `Shooting Star`, the white banner of the civilization that once unified—and shattered—all seven realms rises again.

---

### Wave 6 (`storyChapterId: 'finale-old-empire-zal'`) — **Set 1 Finale: Return of the Old Empire (`+ Zal`)**
- **Unlocked Roster (`+30` -> `270` Playable + All `16` Rules Cards):** `Zal` (`ZL001–030`, `ZLR01–02`, `ZLB01`).
- **Story Beat:** **Zal**—not an eighth faction, but **The Old Empire** itself—reclaims center stage.
  - **The Imperial Reckoning (`Tax` & Subjugation):** Every Zal card arrives in stark inverted white-and-charcoal, carrying no Loyalty badge and charging **`Tax (T)`** proportional to how divided a warlord's loyalties are (`1`–`4` factions). Fanatical `L4` purists suffer a `-1` starting-hand penalty (`ZLR01 GS (Auto)`).
  - **Old Empire Revealed:** Ruined landmarks (`ZL019 Zal Arena`—the ancient cracked Colosseum!), aristocrats (`ZL010 Zal Noble` in top hat), enforcers (`ZL004 Zal Guard`, `ZL008 Zal Officer`, `ZL011 Zal Eraser`), and infrastructure (`ZL017 Zal Monolith`, `ZL020 Zal Watchtower`, `ZL021 Zal Teleporter`, `ZL018 Zal Generator`) descend to reassert dominion.
  - **Imperial Decrees:** `ZL028 Outlaw` strips rival realms of their `[L3]` and `[L4]` faction rules; `ZL029 Subjugate` taxes every off-field reinforcement; `ZL030 Manipulate` pulls the strings of enemy rules like a chained marionette.
  - **Climactic Arc — The Three `Experiments` (`ZL001–003`):**
    1. `ZL001 Experiment: Mirror` erases individual identity (`matchesAllNames`).
    2. `ZL002 Experiment: Chimera` forces all `7` factions into one card-effect-immune synthesis (`allFactionsL0Permanent`).
    3. `ZL003 Experiment: Purity` unleashes the **7-rayed Zal Sun**, commanding warlords to abandon `L2+` factional purity (`0-Loyalty` or fragile `1/1/1/1` coalitions), liberating banished `Void Cards`, and reshaping the fractured realms into uniform `1/1`–`2/2` subjects.
- **Resolution Setting Up Set 2:** Zal cannot be permanently defeated by any single `L4` faction acting alone (`Outlaw` shuts down `L3/L4`, `Subjugate` punishes greedy plays, `Tax` rewards lean alliances). To survive Zal's return—or decide what rises after the reckoning—the seven realms must stop fighting blind border wars and forge formal **`"Alliance"`** pacts.

---

## 3. Post-Zal Era (`Wave 7+` / Set 2): `"Alliance"` Dual-Faction Pact Concepts

Because the `Loyalty` table explicitly calls **`L2`** the **`[Alliance]`** tier, and `RELEASE_PLAN_DRAFT.md` already verified engine support (`cardHasFaction` / `instHasFaction`, hybrid `parseCardCost`, Kuhn's bipartite matching on `Chimera`), Set 2 **`"Alliance"`** cards (belonging to **two non-Zal factions simultaneously**) map cleanly to story-driven diplomatic/military pacts!

Below are **7 candidate cross-faction `"Alliance"` Pact briefs** directly anchored in the canon cross-faction threads uncovered in our audit (for Alex & Track 2/3 to select from and calibrate against the `7` mechanical Alliance knobs in `RELEASE_PLAN_DRAFT.md`):

| Candidate Alliance Pair | Narrative Pact Premise | Existing Canon Seeds From Set 1 | Hybrid Mechanical Synergy Hook |
| :--- | :--- | :--- | :--- |
| **`Kingdom + Sorcerers`** (*The Royal Arcanum*) | Crown mages formalize particle-alchemy inside fortified walls, trading civic `LV` for `MP` artillery. | `KG018 Wizard` (`Pay 1` for spells), `KG022 Mage`, `KG020 Scholar` / `SR016 Efficient Scholar`, `SR003 Mana Battery`. | Hybrid `LV# #MP` costs reduced together by `Kingdom [L2] Pay`; fortified `Shelter`ed spell batteries. |
| **`Kingdom + Arena`** (*The Crown Tourneys*) | Kingdom castles sponsor regulated bloodsport spectacles instead of border wars—awarding official Prizes. | `KG017 Mercenary`, `AR027 Give Prize` (`Invasion Mode`), `AR017 Friendly Combatant`, `KG011 Keep`. | `Shelter`ed Crowd/Back units swapping with `Headline`/`Sideline` tourney knights; `Cheers` fueling `Pay`. |
| **`Arena + Reanimators`** (*The Undying Circuit*) | *Soul Arena* meets Bloodsport: fighters don't retire when they die—they headline straight out of the grave (`Bury` + `Boos`). | `RA009 Soul Arena`, `AR028 Send in the Clowns`, `AR022 Beverage Distributor` + `RA004 Tired Mason` / `AR018 Tired Combatant`! | **`"Tired"` Tribal Union!** `Boos` + `Bury` triggers (`ARR01` + `RAR01`) feeding recursive 1-HP Crowd/Undead challengers. |
| **`Machines + Gene Hunters`** (*The Bio-Mechanical Singularity*) | Nomadic labs graft `Drones` and `Nuclear` power onto `Absorbed` organisms—merging `Merger` (`MC009`) with `Absorb`. | `MC024 Oblivion Virus` + `GH011 Adapted Virus`; `MC009 Merger` + `GH009 Failed Merge`; `MC004` / `GH005`. | Hybrid `M/P + A#` units that `Store` Power inside living `HyBuildings` or `Absorb` Drones as metallic `Husks`. |
| **`Sorcerers + Chronites`** (*The Void & Eternity Conclave*) | Time-weavers and Oblivion casters study the shattered fabric linking `MP`, `DUR`, and `Oblivion`. | `SR002 Siphon` + `CN011 Time Siphon`; `SR012 Starved Wraith` + `CN024 Planar Wraith`; `SR028 Reconstitute` + `CN025 Dimension Weaver`. | Hybrid `MP + CN` spells whose `DUR` trades against `Oblivion` / `Drain` and reverses into `Past` when Drained. |
| **`Machines + Reanimators`** (*Necro-Industrial Foundry*) | Automated assembly lines excavate and rewire bone-yards, powering dead constructs with volatile `Power`. | `MC023 Structure Sapper` + `RA019 Returned Demolitionist`; `MC018 Battery` + `RA017 Soul Lantern`; `RA025 Embalmed King`. | `Bury` + `P` costs; `Drones` entering as `Living` `[L2]` bodies (`playtest-decks.csv` *Living Zapper* archetype!). |
| **`Chronites + Kingdom`** (*The Timeless Citadel*) | Royal chroniclers and `Chronite` sentinels lock fortresses outside linear `DUR` decay (`Tax Collector` + `Extend`). | `KG029 Tax Collector` (`+1 DUR` to spell!), `CN003 Extend`, `CN008 Sentinel`, `CN047 Sharp Sniper`. | Hybrid `LV + CN` fortifications (`Past`/`Back` `Shelter` shields) preserving Kingdom walls across `0 DUR` flips. |

---

## 4. Recommended Narrative Deliverables for Upcoming Milestones

Once Alex reviews [LORE_BIBLE_AND_IMPLICATIONS_DRAFT.md](file:///c:/Users/udons/Documents/GitHub/remnants-test/docs/lore/LORE_BIBLE_AND_IMPLICATIONS_DRAFT.md) and confirms the core canon questions (§3):
1. **Wave 1 Lore Codex (`docs/lore/WAVE_1_CODEX.md`):** Short, punchy in-client Codex entries for `The Collapse of Zal`, `Kingdom`, `Sorcerers`, `Arena`, and `Prologue: The Broken Crowns` ready for Track 4 to surface in the UI/Rules drawer.
2. **Card Flavor-Text Micro-Pass (`docs/lore/FLAVOR_TEXT_DRAFTS_WAVE1.md`):** Optional 1-line flavor epitaphs for all `90` Wave 1 cards (`Kingdom`, `Sorcerers`, `Arena`), strictly synced to mechanical behavior and artwork.
3. **Episodic Story Scripts (`Wave 2–6`):** 300–500 word story-beat vignettes accompanying each wave unlock and culminating in the `Zal` Set 1 Finale + `Set 2: Alliance` teaser.
