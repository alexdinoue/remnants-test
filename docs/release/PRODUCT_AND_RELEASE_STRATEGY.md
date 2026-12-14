# Remnants TCG — Product Model, Hosting Economics, Physical LCG & Release/Marketing Strategy

> **Track:** `Track 5 — Lore, Story Beats & Release Roadmap` (`docs/release/**`)  
> **Status:** Strategy Brief v1 (`Dec 14, 2026`)  
> **Core Designer Philosophy (Alex):** Keep *Remnants* accessible and **not expensive**—ideally free-to-play digitally while sustainably covering hosted multiplayer costs, paired with an optional physical card offering for tabletop fans despite physical tracking quirks.

---

## 1. Track Organization Recommendation: Keep Product & Marketing Inside **Track 5** (No 6th Track Needed Yet)

- **Why Track 5 Is the Natural Home:**
  1. **One Unified Calendar:** In *Remnants*, every release wave (`Wave 1: KG·SR·AR` → `Wave 2: Machines` → `Wave 3: Reanimators` → `Wave 4: Gene Hunters` → `Wave 5: Chronites` → `Wave 6: Zal` → `Set 2: Alliance`) is simultaneously a **story beat**, a **format unlock**, a **marketing event**, and a **physical expansion unit**. Splitting "Release Roadmap" (`Track 5`) from "Product & Marketing" (`Track 6`) would duplicate context across two non-code markdown tracks.
  2. **Zero Code Contention:** Tracks 1–4 exist separately because they edit concurrent TypeScript/React/Worker code (`src/sim`, `src/engine`, `src/data`, `src/components`). Product, pricing, physical edition specs, and marketing live cleanly inside `docs/release/**`, which Track 5 already owns exclusively.
- **When to Spin Off a Track 6 Later:** Only if/when we start writing **production billing/account/e-commerce code** (e.g., Stripe checkout, persistent user accounts/cosmetics inventory in `worker/`, or a separate marketing site/print-pipeline) that needs isolated engineering ownership away from Track 2 and Track 4.

---

## 2. Digital Product & Hosting Economics: Why *Remnants* Can Be 100% Free-to-Play (Zero Pay-to-Win)

### A. Real Hosting Cost Audit of Our Current Cloudflare Architecture (`wrangler.jsonc`)
Inspecting our live deployment stack (`Cloudflare Workers Static Assets` + `MatchRoomDO` SQLite-backed `Durable Objects`):
1. **Solo vs. Bot, Deckbuilding, Tutorial, Rules & Codex = `$0.00` Marginal Hosting Cost:**
   - The React SPA and `hybridBot` AI run **100% client-side in the player's browser**, served via Cloudflare Workers Static Assets (which has **free static requests & bandwidth**). Whether `100` or `100,000` players brew decks and battle AI bots, server compute cost is **zero**.
2. **Hosted 1v1 Online Matches (`MatchRoomDO`) Are Remarkably Cheap:**
   - Unlike real-time action games (60 ticks/second), a full 1v1 *Remnants* match exchanges roughly `150–400` small JSON WebSocket messages over `10–20` minutes.
   - Cloudflare's **`$5/month` Workers Paid base plan** already includes `10M` Worker requests, `1M` Durable Object requests, `400,000 GB-s` duration, and `5 GB` SQLite storage per month (and with Durable Object WebSocket Hibernation + room TTL cleanup, idle player "thinking time" between clicks bills virtually zero active compute).
   - **Bottom Line:** You can host **thousands to tens of thousands of online 1v1 games per month for roughly `$5–$20/month`**! Hosting costs only become noticeable if *Remnants* becomes a breakout hit with tens of thousands of daily active online players—a great problem to have, and easily funded without gating cards.

### B. Why Never Gating Cards Behind Booster Packs Is Both Ethical *and* Your Best Hook
- *Remnants*' magic is **4-Point Loyalty modularity** (`L4`, `L3/L1`, `L2/L2`, `1/1/1/1`, `L0` splashes, `0-Loyalty Zal`). Locking cards behind gacha packs would cripple theorycrafting on Day 1.
- **"100% Free in Browser · Every Released Card Unlocked · Zero Booster Packs · Click & Play in 3 Seconds"** is an **enormous goodwill magnet** in indie TCG/board-game communities.

### C. Sustainable, Low-Friction Ways to Cover Hosting (and Fund Art/Servers)
1. **Optional "Realm Supporter / Founder Pack" (`$5–$12` one-time, or `$3/mo` Ko-fi / Patreon / Stripe):**
   - Purely cosmetic & convenience perks: alternate card sleeves (`SLEEVE.svg` variants like *Central Hub Monolith*, *Animated Chronite Prism*, *Gold-Trim Classic*), custom playmats, supporter badge in 1v1 lobbies, cloud-synced deck library across devices, and name in the **Founders Codex**.
2. **Physical Card Sales Cross-Subsidizing Digital Hosting:**
   - Just like *Radlands*, *Star Realms*, or community digital implementations of tabletop dueling games, the **free browser game acts as the ultimate frictionless demo** that converts passionate players into buyers of physical decks!

---

## 3. Physical Edition Strategy: Living Card Game (LCG) Faction Packs + Smart Tabletop Aids

### A. Why *Remnants* Fits the **LCG / Faction-Box Model** Perfectly
Because each faction has **exactly `30` playable card designs** (`max 4 copies` = `120` playable cards + `2` Rules/Keywords cards):
- **Zero blind-pack gambling:** A single **Faction Pack (`~135–140` cards)** can hold a **complete `4x` tournament playset of all `30` cards** (`120` cards), the `2` Faction Rules & Keywords cards, plus `15–18` dedicated **Overlay / Token Cards** (`MP`, `Drone`, `Crowd Member` / `Clown`, `Husk`, `Purity` / `Void`).
- Alternatively, a **Wave 1 Two-Player Duel Box (*"The Broken Crowns"*)** can bundle `3` curated, ready-to-play `40`-card decks (`Kingdom`, `Sorcerers`, `Arena`) + tokens + `LV`/`MP`/`Cheer`/`Boo` tracker dials for **`~$20–$25`** so two friends can open the box and duel immediately!

### B. Solving the "Tricky Physical Play" Friction Cleanly (`Over the Table` Tab)
The tricky parts of physical *Remnants* are **hidden cardbacks in hybrid/Chronites decks**, **in-hand/on-board token conversions (`MP`, `Husk`, `Drone`, `Crowd Member`, `Void`)**, and **stat/DUR tracking**. Physical products can turn those quirks into tactile strengths:
1. **Opaque Sleeves Required for Hybrid / Chronites Play:** Bundle (or sell alongside) official opaque matte **Central Hub Sleeves** (`SLEEVE.svg`).
2. **Dedicated Clear/Half-Height Token Sleeve Inserts or Printed Token Overlays:** Slide a thin `MP` / `Husk` / `Drone` / `Crowd Member` / `Clown` / `Void` half-card into the front of an opaque sleeve over the original card! That keeps the card's original identity physically attached *and* public (`GA #10`!), while making hand/discard/board tracking effortless!
3. **Punchboard / Dial Resource Trackers:** Simple dual-wheel dials or track cards for `Player HP (10)`, `Kingdom LV (1–9)`, `Machines M / Stored P`, and `Arena Cheers / Boos`.

### C. Zero-Risk Physical Rollout Ladder
1. **Stage 1 (At Digital Wave 1–2):** Free (or pay-what-you-want) **Official Print-and-Play (PnP) PDF** exported straight from our `500×700` Classic Card Studio pipeline (`cardPngExporter.ts`).
2. **Stage 2 (Mid-Set Waves):** **Print-on-Demand (PoD)** Faction Packs via *The Game Crafter*, *DriveThruCards*, or *MakePlayingCards* (`$0` upfront inventory risk; printed and shipped directly to superfans).
3. **Stage 3 (Right After Digital Wave 6 `Zal` Finale):** **Crowdfunded "Remnants: Complete Set 1 Collector's Box" (Kickstarter / Gamefound)**!
   - *Why waiting until Wave 6 for a big print run is genius:* By Wave 6, thousands of online & Bot Lab games will have **battle-tested every card's wording and balance to perfection**—meaning **zero printed card errata**, plus a warm audience of digital players ready to back Day 1!

---

## 4. Release Schedule & Go-To-Market Playbook

### A. Recommended Wave Cadence (`~4–5 Weeks` Per Wave = 6-Month Set 1 Season)

| Timing | Release Milestone | Card Pool | Primary Marketing & Community Hook |
| :--- | :--- | :---: | :--- |
| **Month 0 (Launch)** | **Wave 1: *The Hub Reopens*** (`Kingdom · Sorcerers · Arena`) | `90` Cards | *"Play free in your browser right now—no sign-up, no packs, 3 wild engines + 12 hybrid combinations."* |
| **Month 1** | **Wave 2: *The Self-Running Forge*** (`+ Machines`) | `120` Cards | First expansion beat! Dual `Material`/`Power` grid + infinite `1/1 Drones` + Boss Bot event. |
| **Month 2** | **Wave 3: *Cult of the Undying Crown*** (`+ Reanimators`) | `150` Cards | *"2 hand-plays per turn—because your Discard pile IS your real hand."* |
| **Month 3** | **Wave 4: *The Escaped Menagerie*** (`+ Gene Hunters`) | `180` Cards | Parasitic `Absorb` stacks, `HySpells`, stolen opponent cards, and *why this faction refuses L2/L4 rules*. |
| **Month 4** | **Wave 5: *Wings in Folded Time*** (`+ Chronites`) | `210` Physical (`240` Rows) | Double-faced `Past // Future` cards replacing Back/Front + `Tachyonite` `SPD 4` reveal. |
| **Month 5–6** | **Wave 6: *The Old Masters Wake*** (`+ Zal` Set 1 Finale) | `270` Cards | Non-faction `0-Loyalty` builds, `Tax (T)`, `Void Cards`, `Experiments`, + **Physical Set 1 Box Announce**! |
| **Month 7+** | **Wave 7+: *Set 2 — Alliance*** (Dual-Faction Era) | `270+` Cards | First dual-faction `"Alliance"` cards & cross-realm story pacts voted/shaped by Season 1 tournament results! |

### B. High-Signal, `$0`-Budget Indie Marketing Channels
1. **Frictionless Share Links ("1-Click Challenge & Deck Links"):**
   - Because *Remnants* runs in a browser, sharing a 1v1 room URL or a clickable deck URL that drops a friend straight into a match (with a strong `hybridBot` sparring mode if solo) turns every player into a recruiter.
2. **Designer Deep-Dive Posts Targeting Systems-Driven Card Gamers:**
   - Communities like `r/Netrunner`, `r/custommagic`, `r/FleshandBloodTCG`, `r/boardgames`, `r/digitaltabletop`, `r/WebGames`, and *BoardGameGeek* love **transparent designer essays** (*"Why I replaced mana screw with 7 incompatible resource systems and a 4-point rule-mixing budget"*, *"How we evolved an AI bot lab to balance 270 asymmetrical cards"*).
3. **Interactive Weekly / Per-Wave Boss Puzzle or `Invasion Mode` Gauntlet:**
   - Single-player browser players love `Invasion Mode` (stealing `Prize` cards from escalating faction bosses across the Central Zal Hub!). A built-in solo `Invasion Mode` ladder keeps solo players hooked even during off-peak matchmaking hours and feeds directly into 1v1 PvP queues.
4. **Community Influence on Set 2 `"Alliance"` Story Beats:**
   - During Wave 6 (`Zal` Finale), let online tournament / `Invasion Mode` faction win-rates influence **which two realms sign the very first Set 2 `"Alliance"` Pact**—turning competitive play directly into canon story!
