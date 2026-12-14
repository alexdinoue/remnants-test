# Remnants TCG — Product Model, Extended Beta, Budget & Go-To-Market Strategy (v3)

> **Track:** `Track 5 — Lore, Story Beats & Release Roadmap` (`docs/release/**`)  
> **Status:** Locked Strategy Reference v3 (`Dec 14, 2026`)  
> **Companion Playbooks:**
> - [STORY_BEAT_WAVE_OUTLINE.md](file:///c:/Users/udons/Documents/GitHub/remnants-test/docs/release/STORY_BEAT_WAVE_OUTLINE.md)
> - [AUDIO_AND_ART_PRODUCTION_PLAYBOOK.md](file:///c:/Users/udons/Documents/GitHub/remnants-test/docs/release/AUDIO_AND_ART_PRODUCTION_PLAYBOOK.md)
> - [EXTENDED_BETA_AND_DEVLOG_PLAYBOOK.md](file:///c:/Users/udons/Documents/GitHub/remnants-test/docs/release/EXTENDED_BETA_AND_DEVLOG_PLAYBOOK.md)

---

## 1. Executive Summary: The Three-Phase Rollout Plan

Because *Remnants*' core rules engine (`270` playable cards + `16` faction rules cards) and holistic balance are nearly complete, product execution follows a **deliberate, low-burn, high-craft three-phase arc**:

```mermaid
flowchart LR
  P1["Phase 1: Extended DIY Beta<br/>Slow, Meaningful Community Buildup<br/>UX Polish + DIY Art/Audio Prep + Devlogs"] --> P2["Phase 2: Art, Audio & UX Lock-In<br/>100% Human Vector Art, SFX & Music<br/>Wave-1 Front Door Finalized"]
  P2 --> P3["Phase 3: Accelerated Wave Cadence<br/>Wave 1 -> Machines -> Reanimators -> GH<br/>-> Chronites -> Zal -> Set 2 Alliance"]
```

1. **Phase 1 — Extended DIY Beta (Current Focus):**
   - Do as much UX, visual cleanup, and audio groundwork solo as possible while running an **extended, low-pressure beta** with a small, high-signal community recruited organically (Discord, TTS veterans, and Alex's YouTube channel).
   - Focus engineering on **UX readability, game-feel, and smoothing out final minor balance kinks**.
2. **Phase 2 — Art & Audio Lock-In (100% Human-Made, Zero AI Assets):**
   - Combine solo DIY work (e.g., real card-foley SFX, vector sigil cleanup) with surgical freelance spend (`~$2,000–$4,500` budget ceiling) for original human-composed music loops, mastered faction SFX, key art, and unified human vector card icons (prioritizing Wave 1's `90` cards first).
3. **Phase 3 — Accelerated Story-Wave Release Cadence:**
   - Once visuals, audio, and UX feel rock-solid, shift to a brisk **`~4–5 week` per-wave public cadence**:
     - **Wave 1:** `Kingdom · Sorcerers · Arena` (`90` cards)
     - **Wave 2:** `+ Machines` (`120` cards)
     - **Wave 3:** `+ Reanimators` (`150` cards)
     - **Wave 4:** `+ Gene Hunters` (`180` cards)
     - **Wave 5:** `+ Chronites` (`210` physical / `240` rows)
     - **Wave 6 (Set 1 Finale):** `+ Zal` (`270` cards)
     - **Wave 7+ (Set 2 Era):** `"Alliance"` Dual-Faction Frontier Pacts (plus future `30+` card expansions & unopened realms if demand thrives).

---

## 2. Core Product Principles & Lessons From *Runes of Zun / ROZO*

1. **Community Size Over Extraction:**
   - *Remnants* does not carry personal livelihood pressure or crowdfunding debt.
   - **Never paywall playable cards, custom friend lobbies, or ranked matchmaking.** In a dueling game (`1v1`, plus future **`2v2`** team dueling), every free player enriches queue health and word-of-mouth invites.
2. **Zero Booster Gacha — Set/Faction Completeness by Design:**
   - Every faction's base set is a tight, self-contained **`30`-card toolkit** designed around the **4-Point Loyalty System**. Players should always experience deckbuilding as pure creative theorycrafting, never pack-grinding.
3. **Goodwill-Only Digital Monetization:**
   - **Core Browser Game = `100% Free`**.
   - **Optional Supporter Support:** Ko-fi / Patreon or a small flat **`$5–$10` Supporter Pack** granting pure cosmetics (sleeves, playmats, lobby badge, Founders Codex credit, cloud deck sync).
   - **Future Optional DLC / Crowdfunding (Only After Proven Demand):** If the community grows large, crowdfund or offer modest DLC strictly for high-value extras (**rich solo/co-op campaigns, deluxe cosmetics/music, or physical LCG boxes**)—never locking competitive multiplayer behind a tollbooth, and never taking on unfulfilled physical manufacturing risk upfront.

---

## 3. Hosting Economics on Cloudflare (`wrangler.jsonc`)

Our live stack (`Cloudflare Workers Static Assets` + SQLite-backed `MatchRoomDO` Durable Objects) keeps ongoing server overhead tiny:
- **Solo vs. Bot / Deckbuilder / Rules / Tutorial (`$0.00` Marginal Cost):** Runs 100% client-side in the player's browser off free Cloudflare Static Assets.
- **Hosted 1v1 Multiplayer (`MatchRoomDO`):** A 15-minute turn-based match exchanges only `~150–400` small JSON WebSocket messages. Under Cloudflare's **`$5/month` Workers Paid** tier (with WebSocket Hibernation + room TTL cleanup), **thousands to tens of thousands of hosted 1v1 games per month fit inside `~$5–$20/month`**.

---

## 4. Handling Beta Gating ("Two-Ring Beta")

To avoid **"Rollback Loss Aversion"** (where public beta testers play all `8` factions for months and feel penalized if `5` factions are locked away when Wave 1 officially launches):
- **Ring 1 — Public Front Door (`Wave 1: Kingdom · Sorcerers · Arena`):** Default new browser visitors and standard matchmaking to the `90`-card Wave 1 pool so newcomers get clean onboarding and the public card pool *only ever grows* from Beta → Launch → Waves 2–6.
- **Ring 2 — Opt-In `"Playtest Lab (Full Set 1 — All 8 Factions)"`:** Keep an explicit, clearly labeled *"Experimental / Pre-Release Balance Lab"* mode in Custom Rooms and vs. Bot so trusted Discord/TTS testers can playtest all `270` cards throughout the extended beta. *(No need to hide upcoming cards from determined TTS/deckbuilder snoopers—clear labeling solves expectations cleanly.)*

---

## 5. Physical Card Strategy (Living Card Game Model)

Because each faction has `30` unique playable cards (`4x` full playset = `120` cards + `2` Rules/Keywords cards + `~15` token inserts = `~137` cards per faction):
1. **Format:** Complete **LCG Faction Packs** or a **2-Player Starter Duel Box**—zero randomized booster packs.
2. **Tabletop Ergonomics (`Over the Table`):** Pair opaque sleeves (`SLEEVE.svg`) with **thin half-height/transparent token sleeve inserts** (`MP`, `Drone`, `Crowd Member`/`Clown`, `Husk`, `Purity`/`Void`) that slide in front of a sleeved card so its converted state and public original face stay physically paired (`GA #10`).
3. **Zero-Debt Rollout Ladder:**
   - **Step 1:** Free / Pay-What-You-Want **Print-and-Play PDF** exported from `cardPngExporter.ts`.
   - **Step 2:** Zero-inventory **Print-on-Demand (PoD)** via *The Game Crafter* / *DriveThruCards* / *MakePlayingCards*.
   - **Step 3:** **Crowdfunded Set 1 Collector's Box *after* Digital Wave 6 (`Zal`)**, guaranteeing battle-tested, zero-errata card text and an established backer community.
