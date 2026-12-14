# Remnants TCG — Extended Beta & YouTube Devlog Playbook

> **Track:** `Track 5 — Lore, Story Beats & Release Roadmap` (`docs/release/**`)  
> **Status:** Operations Reference v1 (`Dec 14, 2026`)  
> **Strategy:** Slow, meaningful solo-led Extended Beta focusing on UX polish and tight community feedback first, followed by faster Wave 1 → Wave 6 rollouts once human art and audio are locked.

---

## 1. Extended Beta Checklist & Phase Gates

### Gate A — Starting the Small-Community Extended Beta (Immediate / Near-Term)
- [x] Core `270`-card + `16`-rule engine & holistic balance in strong shape.
- [ ] **Online 1v1 Playtest Loop Smooth (`Track 2` + `Track 4`):** Room code / 1-click invite link, clean reconnect, clear prompts/Reply-Chain visibility, and match-end rematch flow.
- [ ] **UX Readability Pass (`Track 4`):** Clear phase/priority indicators, readable card hover/drawer inspection, public-knowledge flipped token visibility (`MP`, `Crowd`, `Drone`, `Husk`, `Void`), and clean deck selector.
- [ ] **Two-Ring Format Selector (`Track 2` + `Track 4`):**
  - Default new-player preset: **`Wave 1 — The Hub Reopens (Kingdom · Sorcerers · Arena)`** (`90` cards) for clean onboarding.
  - Opt-in custom room / bot toggle: **`Balance Lab — Full Set 1 (All 8 Factions, Experimental)`** (`270` cards) for trusted playtesters.
- [ ] **Community Feedback Loop:** Dedicated Discord server (or channels) for `#match-looking-for-game`, `#bug-reports`, `#balance-notes`, and `#deck-brews`.

### Gate B — Graduating From Extended Beta to Accelerated Wave 1 Public Push
- [ ] Wave-1 (`90` cards) unified human vector/sigil art pass complete.
- [ ] Core tabletop/combat SFX + Wave-1 faction SFX + `3–4` human-composed music loops live in-client (with volume/mute toggles).
- [ ] Wave-1 Lore Codex ([WAVE_1_CODEX_DRAFT.md](file:///c:/Users/udons/Documents/GitHub/remnants-test/docs/lore/WAVE_1_CODEX_DRAFT.md)) & quick interactive/visual "How Loyalty, SPD & Front/Back Work" onboarding available in-app.
- [ ] Optional Ko-fi / Patreon / Supporter link & YouTube/Discord links wired cleanly in footer/menu.

### Gate C — Accelerated Wave Cadence (`~4–5 Weeks` Per Wave Once Gate B Locks)
- **Wave 1 (`KG · SR · AR`) → Wave 2 (`+ Machines`) → Wave 3 (`+ Reanimators`) → Wave 4 (`+ Gene Hunters`) → Wave 5 (`+ Chronites`) → Wave 6 (`+ Zal` Finale) → Wave 7+ (`Set 2: Alliance`)**.
- Each wave pairs `30` unlocked cards + `3` faction SFX cues + a `300–500` word Story Beat + a themed vs.-Bot `Invasion Mode` boss challenge + a weekend community 1v1 Swiss/bracket event.

---

## 2. UI Copy & Placeholder Community Links (For `Track 4` Integration)

Whenever Track 4 adds community/support links or format badges in the client header/footer/modals, use clean central constants (easy to swap once final URLs are live):

- **Format Badges:**
  - `Wave 1: The Hub Reopens (Kingdom · Sorcerers · Arena)` — *"Recommended · 90-card launch format"*
  - `Balance Lab: Full Set 1 (All 8 Factions)` — *"Extended Beta Vault · All 270 cards unlocked for testing"*
- **One-Line Tagline:** *"Clash parallel realms across the Remnants of the Zal Empire — mix cards and game rules with the 4-Point Loyalty System."*
- **Configurable Social / Support Link Slots (`null`/hidden until URL is set):**
  - `DISCORD_INVITE_URL` (*"Join Playtest Discord"*)
  - `YOUTUBE_CHANNEL_URL` (*"Devlogs & Design Lab"*)
  - `SUPPORTER_URL` (*"Support Server Hosting (Ko-fi / Patreon)"* — zero gameplay lockouts)

---

## 3. YouTube Channel Content Playbook (*9 Kings* Audience → *Remnants* & *ROZO* Design Craft)

With `~130` subscribers and `100–500` views per video on *9 Kings*-adjacent strategy videos, your existing audience already selects for **systems thinkers who value synergy depth over flashy 3D graphics**.

### Channel Positioning
- **Identity:** *"Indie Strategy & Card Game Designer — Building Remnants TCG & Balancing Live Card Games (ROZO)"*
- **Cadence During Extended Beta:** Low-pressure **`1` video every `2–3` weeks** so solo dev + DIY polish stays sustainable while steadily recruiting `20–50` high-signal testers per upload.

### First 6 Episode Blueprints (Ordered for Smooth Audience Transition)

1. **Ep 1 (The Bridge):** *"What 9 Kings Taught Me About Broken Synergies (And Why I Built My Own Card Game)"*
   - Connects directly to why existing subscribers subbed, introduces the **4-Point Loyalty rule-mixing hook**, and invites the first small batch of browser beta testers.
2. **Ep 2 (The Algorithm Hook):** *"I Built an AI Bot Lab That Played 6,000 Games Overnight to Break My Card Game"*
   - Walks through real evolutionary bot discoveries in *Remnants* (how bots found degenerate lines, how replay autopsies fixed them) — high click-through appeal even for viewers who have never heard of *Remnants*.
3. **Ep 3 (Core Design Deep Dive):** *"How to Fix Mana Screw Forever: 7 Factions Playing 7 Different Card Games"*
   - Compares `Kingdom` (`0`-mana `LV` escalation), `Sorcerers` (any card flips into `MP`), and `Arena` (`Cheers` & `Boos` from things dying), showing real browser matches.
4. **Ep 4 (Live Balance Craft):** *"What It's Actually Like Balancing a Live Commercial Card Game"*
   - Constructive, craft-focused lessons from designing/balancing cards and bots on *ROZO* alongside *Remnants* — builds designer credibility and cross-pollinates TCG players.
5. **Ep 5 (The Speed Floor Stack):** *"Why I Replaced Magic's Stack With a 'Speed Floor' Bidding War"*
   - Highlights `SPD 0–3` (and teasers `SPD 4`!) Reply Chains with tight 30-second gameplay clips where one high-SPD Reply flips a match.
6. **Ep 6 (DIY Polish Log):** *"Making a Browser Card Game Feel Physical (Without AI Art or a Huge Budget)"*
   - Documents your hands-on UX, real card-foley SFX, and human vector sigil overhaul—rallying indie fans right as you transition from Extended Beta toward Wave 1 launch!
