# Remnants TCG — Full Card, Rules & Client UI Audit Report

**Date:** 2026-12-10  
**Scope:** All **270 playable cards** (30 per faction across 8 factions, including 60 Past/Future Chronites rows), all **16 Rules Cards**, all **10 General Rules spreadsheet tabs**, all **React client UI components**, and the **Sorcerers heuristic bot** + **60-game round-robin matrix**.  
**Verification Gate:** `npm.cmd run check` (`tsc --noEmit`, `145/145` tests passing, clean `vite build`), live browser smoke verification on `http://localhost:3000/` (`0` console/page errors), and a `3,960`-game round-robin simulation matrix (`STUCK=0`, `ENGINE_ERROR=0`, `INVARIANT_VIOLATION=0`).

---

## 1. Executive Summary & Checkpoints Landed

| Commit | Wave | Summary |
|---|---|---|
| `2ba4f21` | Canon & UI Cleanup | Removed card art preview/lightbox from `InlineCardDrawer.tsx`; created `docs/CANON_RULINGS.md` recording confirmed rulings (`KG001` optional spell destroy, `RA002` 2 other cards, Reanimators hand-play cap). |
| `3873f1a` | Client Wiring 1 | Rendered true token faces (`Crowd Member`, `Drone`, `Husk`, `Void Card`, `Purity Token`, `MP Card`); wired `+1 Cheer` / `+1 Boo` Crowd Member exhaust, Sidelined return to Front, Machines Store power transfer (`+1P` / `-1P` / `Fill Store`), `asPurityToken`, `useAlternateCost`, and `attachMpHandIndices`. |
| `ca2613b` | Client Wiring 2 | Fixed Gene Hunters `FactionEffectsPanel` readiness (`GENE_GR_HAND_TO_HUSK` L1+ repeatable, `GENE_GR_ABSORB_BOARD` L0 OPT, `GENE_L3_MOVE_ANY` `"Any"` region cards); added `src/engine/clientWiring.test.ts`. |
| `b7e286e` | Engine Wave 1 | Core cross-faction fixes: hook/ability isolation for facedown tokens (`CROWD_MEMBER`, `DRONE`, `HUSK`, `VOID`, Clowns, Purity), `VOID` persistence on revert/discard (GA #9), `GHR01` L3 Husk discard controller, Sorcerers L1+ `preserveMp`, `kingdomSkippedBattleAndDraw` draw lock, active `isSlotLocked`, Arena Back non-slot cap, `CROWD_MEMBER` as Arena Minion/LR0, per-instance SPD counters, Obliterate ignoring `immuneToDestroyEffects`, `GS_USE` auto-pass fix, and `onOwnerPlayedCard` prompt/sideline queueing. |
| `816c27d` | Engine Wave 2A | Arena, Machines, Chronites & Combat core triggers: `AR002`/`AR017` `currentHp > 0` survival guard, `AR003` opponent sideline faceup + C phase, `AR006` Encore Chant continuation after prompt, `AR018`/`AR022` exhaust/unexhaust notifications (including Start phase & Sidelined return), `AR027`/`AR029` play guards, `MC010` hidden hand labels, `MC007`/`MC016` per-instance `preValidate`, `MC011` Dampener pre-damage `-1 ATK`, `CN005` reply suppression fix, Chronites L2 Past attack OPT/no-player/Front-bypass, defending battle hooks (`onBattleDamageDealt`/`onBattleDestroyedTarget`/`onBattleFailedToDestroyTarget`), `SR012` empty-MP check for both players, Arena L4 self-attack restricted to Front, Arena G/R conversion lowered to LR0. |
| `4943de2` | Engine Wave 2B | Implemented **Arena `[L1] GS (Use)`: Draw 1, then Sideline 1 from hand** (`ARENA_L1_GS_SIDELINE`) in post-Mulligan `GS_USE` window; added `isCardCombatPlayable` so `C (Re, Play)` cards like `AR029` Halftime Show work in Combat phase; fixed `AR029` opponent heal chooser; `AR025` legal target filtering; `AR019`/`AR020` `VOID`/Unique/Front-cap checks; `ARR02` `tempHeadlineHp` cleanup on Sideline; `MC005` Lightning Rod multi-target intercept; `MC014` Vaporize Arena L2+ award; `MC015` field-owner check; `MC019` dynamic-ATK minions; `MC023` Structure Sapper marks only on actual damage > 0. |
| `59ff8cc` | Engine Wave 3 | Chronites & Reanimators fixes: `CN019` Accelerate no longer wipes its own `pendingSpdModifier` and persists `+2 SPD` until EOT; removed overbroad `CN036`/`CN053` global SPD auras; `CN001`/`CN021`/`CN038` check `heraldActor === owner`; `CN006` prefers `destroyerInstanceId`; `CN009`/`CN010`/`CN029`/`CN030` check `card.region`; `CN011`/`CN019`–`CN022` per-instance `preValidate`; `CN024` clears `pendingCostReduction`; `CN052` temp +2 HP expires at Start even if Empower leaves field; `{ fromHand: true }` on Chronites discards; `CN031`/`CN032` mandatory `minTargets: 1`; `RAR01` L2 Turn 1 Start prompts discard choice when `hand.length > 1`; `RAR01` `S (Auto)` snapshots hand-play bonus at Start; `RA006` exact 1 HP; `RA007`/`RA014` mandatory Reanimate; `RA011` blocks Reanimate at >=10 discard; `RA025` alternate Bury on Reanimate & self/overflow damage before `(Play)`; `RA027` empty Oblivion guard; `RA028` active-battle-only `-1 ATK`; `RA029` banishes disabled cards & calls `onBeforeLeaveField`. |
| `1932423` | Engine Wave 4A | Gene Hunters & Zal fixes: `GHR01` L3 orphan Husk rescue uses host controller (preserving `originalOwner`); `GHR02` A# Absorb excludes locked/inactive cards, cleans Shelter, and fires absorbed card's own `onCardAbsorbed` (`GH022`); `GH001` spell-only destroy prevention + `sourceInstanceId`; `GH003` non-negative stat clamp; `GH004` `cardMatchesName` for Mirror; `GH005` verifies sacrifice left play; `GH007` exact overkill math (`-target.currentHp`); `GH016` excludes Sheltered/`cannotBeAttacked`; `GH018` & `ZL020` check `isBackSource === true`; `GH019` optional "up to 2" Husks + gene marker for `GH020`; `GH021` checks `target.owner`'s discard; `ZL003` allows own legal L2+ cards as Purity Tokens; `ZL005`/`ZL027` mask hidden opponent hand labels; `ZL013`/`ZL018` skip locked slots + EOT expiry on `pendingCostReduction`; `ZL016` requires discard before draw + `{ fromHand: true }`; `ZL019` exhausts defender too. |
| `0c49c62` | Engine Wave 4B | Kingdom & Sorcerers fixes: `KG001` Pay-2 Firestorm always self-destroys even at 0 kills; `KG004` Repair matches exact destroyed building in `trueOwner`'s discard; `KG007`/`KG029` `preValidate` blocks duplicate Pay + cross-faction Pay consumption gated on Kingdom L2+; `KG009`/`KG010`/`KG013`/`KG015` Shelter `opt: true` + dedupe across providers; `KG023` Charger respects `blocksAllBattles`/Shelter/`cannotBeAttacked`; `KG024` Squire `OTHER_MINION`; `KGR01` preserves opponent-turn `(Re)` Kingdom plays across turns; `SR005` Mana Leech `phase === 'C'`; `SR008` Enforcer `opt: true`; `SR010` Mimic affordability filter & Shelter cleanup; `SR012` GA #7 oblivion owner; `SR017` `Math.min(amount, hp)` + `{ fromHand: true }`; `SR020` Inhibitor `-1 ATK` moved to `onBeforeJoinBattle` (pre-Step-5!); `SR022` controller `zalTax` + GA #7 oblivion owner; `SR023`/`SR028`/`SR029` `revertCardToOriginalFace`; `SR024` exact count + `VOID` filter; `SR025` verifies self-obliterate before draw 2; `SR026` hides unpayable Drain 4 option. |
| `b4aa854` | Client UI Wave 5 | Generalized `GS_USE` banner/Reply Chain strip & auto-pass; padded 6th/overflow slots (`ZL014`/`MC022`/Arena Back/Drones); added Stored Power, Chronites L2 Top Deck Revealed, Chronites L4 Set-Aside CN, and `Outlaw`/`Subjugate`/`Manipulate` header badges; validated `isPlaceableTarget` with `validateCardPlay`; rendered `revealedInHand` cards face-up when opponent hand is hidden + GA #10 MP card names; listed `attachedMp` names & generic marker names in `InlineCardDrawer`; fixed `EffectPromptPanel` `promptResetKey` with `nextEventSeq`; added `describeEffectOp` descriptions; fixed LR0 legality in `DeckBuilderView.tsx`. |
| `896388e` | Bot Wave 6 | Upgraded Sorcerers heuristic bot: GS tutor priority (`Mana Battery` → `Overload` → `Conjure` → `Assistant` → `Immortal Construct`), Sorcerers partial mulligan keeping engine pieces, uncapped `ATTACH_MP_BATCH` & on-play attach up to 5–6 MP with per-card target thresholds, raised Hand MP buffer to 6–7 while protecting core starters, Mana Battery HP preferred at >=2 HP, aggressive `3 MP → Draw 1` with L3 self-deckout guard, and eliminated the `SR028` Reconstitute cycling loop (`OBLIVION_INDEX` scoring + contextual Hand/Board ability gating). |

---

## 2. Audit Coverage Summary (100% of Canonical Content Checked)

| Area | Audited | Verified Bugs Fixed | Open Rulings for User |
|---|---:|---:|---:|
| **Kingdom** (`KG001`–`KG030`, `KGR01`–`KGR02`) | 30 cards + 2 rules | 11 engine + 2 UI | 3 |
| **Sorcerers** (`SR001`–`SR030`, `SRR01`–`SRR02`) | 30 cards + 2 rules | 15 engine + 4 UI + Bot | 3 |
| **Arena** (`AR001`–`AR030`, `ARR01`–`ARR02`) | 30 cards + 2 rules | 14 engine + 5 UI | 5 |
| **Machines** (`MC001`–`MC030`, `MCR01`–`MCR02`) | 30 cards + 2 rules | 10 engine + 3 UI | 1 |
| **Chronites** (`CN001`–`CN060`, `CNR01`–`CNR02`) | 60 rows (30 pairs) + 2 rules | 13 engine + 4 UI | 2 |
| **Reanimators** (`RA001`–`RA030`, `RAR01`–`RAR02`) | 30 cards + 2 rules | 11 engine + 2 UI | 3 |
| **Gene Hunters** (`GH001`–`GH030`, `GHR01`–`GHR02`) | 30 cards + 2 rules | 12 engine + 3 UI | 3 |
| **Zal** (`ZL001`–`ZL030`, `ZLR01`–`ZLR02`) | 30 cards + 2 rules | 10 engine + 4 UI | 2 |
| **General Rules** (10 tabs + GA #1–#15 + Battle Order) | 10 tabs | 9 core engine fixes | 0 |
| **Total** | **270 playable + 16 rules + 10 tabs** | **~105 engine & UI fixes** | **22 concise questions** |

---

## 3. Items Needing Your Ruling / Input (Not Guessed)

We intentionally left genuinely ambiguous card/rule edge cases untouched (or kept the safest existing behavior) so you can decide canon for each. You can reply with short answers like `A1: Battle only, A2: Yes, ...`.

### Kingdom & Sorcerers
1. **`KG017` Mercenary (0-HP Survival & Non-Destroy Leave):** When Mercenary pays 2 LV to prevent destruction after taking lethal damage (0 HP or below), should it remain at `0 HP` or reset to `1 HP`? And should non-destroy removals (e.g. Obliterate) still allow its save (current tests expect yes)?
2. **`KG001` Firestorm (3/2/1 Distinct Targets):** Must the 3 DMG, 2 DMG, and 1 DMG hits target **different** targets, or can the same target be hit multiple times?
3. **`SR025` Overload `E (Obl)`:** `"Obliterate 1 from top of your deck and your discard"` — is the Discard card always the **top** card of Discard, or a player-chosen card from Discard?
4. **Clarification #8 (`SR003` Mana Battery + Attaching MP):** Can Mana Battery's HP substitute for attaching MP to a Sorcerer card, or ONLY for spending/Draining MP costs (current implementation)?
5. **`SRR02` Orphaned MP Timing:** When a card with attached MP leaves play, should its attached MP go to Discard/Orphans immediately or wait until End-phase Step 31 (current `verticalSlice.test.ts` explicitly tests End-phase Step 31)?

### Arena & Machines
6. **`AR024` Confident Combatant (+2 ATK Duration):** When the opponent chooses a card target, is the `+2 ATK` permanent or only for that battle / Combat phase?
7. **`AR018` Tired Combatant at Arena L0/L1:** `(Play): Exhaust this card` — at Arena L0/L1 where minions already enter exhausted, should `(Play): Exhaust` still count as "exhausting" for triggers like `AR022` Refreshing Beverage?
8. **Destroying a `CROWD_MEMBER` (`ARR01`):** Crowd Members are facedown Arena Minions. Does destroying an opponent's Crowd Member award `+1 Cheer` / own Crowd Member `+1 Boo` at L0/L1, or only faceup active minions?
9. **`AR005` / `AR006` Headline/Sideline Scope:** Can `AR005` (Headline a card for free) and `AR006` Encore Chant target opponent's Back/Front cards, or only your own field?
10. **`AR004` Tag Partner Timing:** Currently scripted as a manual `C (Use)` swap; should it instead trigger automatically when an ally attacks (after the Reply Opportunity)?
11. **`MCR01` Store Transfer Timing:** Currently players can freely store/withdraw Power between Pool and Store cards during any active phase on their turn. Should transfers be restricted strictly to enter/leave/Power-creation moments?

### Chronites & Reanimators
12. **`CN008` Sentinel at Exactly 1 DUR:** When Sentinel reduces DUR by 1 on a 1-DUR card during a non-End phase, does it wait until End/Draw 0-DUR check or trigger Age/Revert immediately?
13. **`CN038` Herald as 1/1 on Spells/Buildings:** When `CN038` Heralds a Spell or Building with `—` ATK / `—` HP as `1/1`, should it gain a real `1 ATK / 1 HP` stat line (current) or only override existing stats?
14. **`RAR02` Bury vs. Generic Discard/Destroy:** Should generic non-Reanimator effects that say "discard" or "destroy" trigger `Living` draw / `Bury` hooks, or ONLY explicit `Bury` costs and effects (current)?
15. **`RA005` Immortal Mausoleum Pronoun `"it"`:** Does `"it"` refer to the Mausoleum itself or its controller?
16. **`RA029` Final Resting Place Non-Destroy Leave:** If Final Resting Place is Obliterated, Buried, or bounced (not destroyed), should the card banished underneath stay banished permanently (current) or return to hand/field?

### Gene Hunters & Zal
17. **`ZL003` Experiment: Purity (`"L0 to all factions"`):** Does Purity **overwrite** your declared Loyalty (lowering L2–L4 down to L0 while active, current) or **add** L0 access to undeclared factions while keeping your declared Loyalty intact?
18. **`ZL009` Sympathizer Undefined `X`:** Card text references `X` without defining it; currently implemented as `+1 ATK` per declared faction. Confirm intended formula for `X`?
19. **`GH013` Gene Converter (`"didn't start in your deck"`):** Does this count your own facedown Husks/Drones (currently no), or only opponent-owned cards?
20. **`GHR01` `"Create 1 Husk"` Placement:** When an effect says "create a Husk" from hand/deck, does it always play directly to an open field slot (current) or can it enter hand?
21. **`GH017` / `GH025` `"different faction"` vs. Zal:** Are Zal cards treated as a distinct faction for `"different faction"` checks (current: yes)?
22. **Headline Crowd Member Cost (`ARR02`):** `ARR02` says `"Headlined Crowd Members are treated as played (you must pay their cost)"`, while `AR005` says `"for free"`. Currently `headlineBoardCard` plays Headlined Crowd Members without prompting for their full cost unless called with `free: false` cost validation — should `ARENA_D_HEADLINE` and non-free Headlines enforce full card play cost payment (LV/MP/M/P/C/B/CN/Bury/Absorb)?

---

## 4. Before vs. After 60-Game Simulation Matrix (`3,960` Games)

Command: `npm.cmd run sim -- --matrix --games 60 --bot heuristic`  
**Aggregate Terminations (After):** `GAME_OVER=3901 · TURN_CAP=31 · ACTION_CAP=28 · STUCK=0 · ENGINE_ERROR=0 · INVARIANT_VIOLATION=0` (78.1s)

| Deck | Before (Baseline) | After (Audit + Bot) | Delta | Notes |
|---|---:|---:|---:|---|
| **Kingdom Chronites** | 89.2% | **89.1%** | -0.1% | Consistent top performer |
| **Agro Arena Kingdom** | 86.6% | **84.5%** | -2.1% | Arena L1 GS (Use) & Crowd fixes active |
| **Full Machines** | 74.5% | **70.5%** | -4.0% | `MC011`/`MC023`/`MC005` fixes active |
| **Drone Spam** | 71.0% | **69.8%** | -1.2% | Clean zero-error Drone overflow |
| **Andrea's Even Kingdom** | 58.3% | **58.0%** | -0.3% | Stable |
| **Even Kingdom** | 56.9% | **53.0%** | -3.9% | `Minion Sorcs` now beats it 55%–45% |
| **Minion Sorcs** | 24.2% | **47.2%** | **+23.0%** | Massive jump! Tutors `Mana Battery`/`Overload`, attaches 3–6 MP, stopped `SR028` loop |
| **Arena Ramp** | 38.4% | **39.4%** | +1.0% | Slight boost from Arena L1 GS (Use) |
| **Full Reanimators** | 43.7% | **38.4%** | -5.3% | Mandatory `RA007`/`RA014`, `RA028` battle-only fix |
| **Reanimator Magic Tricks** | 27.9% | **26.5%** | -1.4% | Stable |
| **Gene Converter Heaven** | 19.7% | **17.0%** | -2.7% | Fixed `GH007` double-overkill bug & L3 Husk rescue |
| **Hand Destruction Sorcs** | 3.8% | **4.9%** | **+1.1%** | 0-minion mill/Stall deck; now wins 28% vs Drone Spam & 17% vs Full Machines via `SR029` mill (`Mana Battery` AvgTurn 4.9, `SR029` played 93×/60 games). Further improvement would need a dedicated multi-turn Stall-lock planner. |

---

## 5. Live Browser Smoke Verification (`http://localhost:3000/`)

Verified live against the running Vite client with **0 console errors and 0 uncaught page errors**:
1. **App & Match Setup:** Loaded cleanly; started `Agro Arena Kingdom` (P1) vs `Minion Sorcs` (P2) in **Solo vs Bot** mode with **P2 Hand Hidden** enabled.
2. **Arena `[L1] GS (Use)` & Crowd Member Rendering:** Post-Mulligan `GS (Use)` banner appeared; clicking `GS Draw & Sideline` drew 1 and sidelined `Confident Combatant` into Back Slot 1 as a face-down **`Crowd Member`** (hiding the original card's name & `2/2` stats).
3. **Inspector Drawer (No Art Preview):** Clicking `Crowd Member` opened the inline drawer showing `(Exh): Gain 1 Cheer or 1 Boo.` + `Exhaust → +1 Cheer` / `Exhaust → +1 Boo` buttons, with **0 modals** and **0 oversized art preview images**.
4. **Live Cheer/Boo Generation:** Clicking `Exhaust → +1 Cheer` exhausted the Crowd Member and incremented P1's header from `C:0 · B:0 · Cap:3` to `C:1 · B:0 · Cap:3`.
5. **Deck Builder LR0 Legality:** On `Even Kingdom` (`Kingdom L4`, `0` in all other factions), `Legal for Loyalty` + `LR 0` cleanly listed all 22 LR0 cards across all factions, validated `4× Rotting Refuse` (`GH028`) as `40/40 Legal`, and accepted adding `Excite Crowd` (`AR007`) without any loyalty error.
