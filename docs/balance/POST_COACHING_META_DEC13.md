# Post-Coaching Bot Lab Meta Baseline (Dec 13 — Commit `fbc1758`)

> **Context:** Following **Track 1 (`Bot Lab`)** commit `fbc1758` implementing `docs/balance/BOT_COACHING_BRIEF_DEC12.md` (`241/241` tests green, `612` coaching verification games + `258` Track 3 round-robin & archetype verification games = **`870` post-coaching games, `0` errors / `0` stuck**).
> **Card Pool State:** Unmodified pre-Patch-1 canonical card data (`src/data/raw/seedTabs.json`).

---

## 1. Full 15-Core-Deck Post-Coaching Round-Robin Standings (`210` Games, Symmetric P1/P2 Seeds)

| Rank | Core Playtest Deck | Faction / Loyalty | Post-Coaching WR | W–L–D | Avg Turns | Pre-Coaching Reference & Shift |
|---:|---|---|---:|---:|---:|---|
| 1 | **Drone Spam** | `Machines L4 + Zal` | **89.3%** | 25–3–0 | 4.7 | Still S+ Turn-4.7 clock (dropped 1g each to `Even KG`, `Minion Sorcs`, `Full MC`) |
| 2 | **Full Machines** | `Machines L4` | **85.7%** | 24–4–0 | 4.8 | Still S+ Turn-4.8 clock, **but** coached `Even KG`, `KG/CN`, & `Arena Ramp` each took `1–1` splits! |
| 3 | **Kingdom Chronites** | `Kingdom L2 / Chronites L2` | **82.1%** | 23–5–0 | 6.7 | Top hybrid (`1–1` vs `Full MC`, `Even KG`, `Agro AR/KG`; `0–2` vs `Drone Spam`) |
| 4 | **Even Kingdom** | `Kingdom L4` *(with `3x Firestorm`)* | **75.0%** | 21–7–0 | 8.5 | **Surged past `Andrea's Even KG` (`+10.7%` gap!)** — `Firestorm` cast in **`100%` (`12/12`)** of drawn Top-6 games! |
| 5 | **Agro Arena Kingdom** | `Arena L3 / Kingdom L1` | **71.4%** | 20–8–0 | 7.8 | Healthy proactive aggro benchmark |
| 6 | **Andrea's Even Kingdom** | `Kingdom L4` *(no `Firestorm`)* | **64.3%** | 18–10–0 | 8.4 | **`-10.7%` behind `Firestorm` Even Kingdom**, isolating `KG001 Firestorm`'s true power! |
| 7 | **Full Chronites** | `Chronites L4` | **57.1%** | 16–12–0 | 8.3 | Healthy upper-midrange |
| 8 | **Minion Sorcs** | `Sorcerers L4` | **51.8%** | 14–13–1 | 8.7 | Rock-steady `~51%` midline anchor (even split `1–1` with `Drone Spam`!) |
| 9 | **Arena Ramp** | `Arena L4` | **42.9%** | 12–16–0 | 8.4 | **Up from `26.3%` (`+16.6%`!)** — peak Crowds `3.4 → 4.9`, `75+` opp-turn floats, `Fan Favorite` casts `3x`, split `1–1` vs `Full Machines`! |
| 10 | **Full Reanimators** | `Reanimators L4` | **39.3%** | 11–17–0 | 6.9 | **Up from `13.1%` (`+26.2%`!)** (`RA L4: Summoning Stone Blitz` also hit **`50.0%` (`6–6`)** vs Top-6 Gauntlet!) |
| 11 | **Reanimator Magic Tricks** | `Reanimators L4 + Zal` | **26.8%** | 7–20–1 | 7.0 | **Up from `13.1%` (`+13.7%`!)** |
| 12 | **Full Zal** | `0-Loyalty Pure Zal` | **25.0%** | 6–20–2 | 14.9 | Up from `18.1%`; high turn count (`14.9T`) |
| 13 | **Full Gene Hunters** | `Gene Hunters L4` | **21.4%** | 6–22–0 | 8.3 | **Up from `2.5%` (`+18.9%`!)** — `Slimalgae` tucked & Husk-buffered `34+` turns (`0` stranded), **split `1–1` vs BOTH `Even Kingdom` & `Full Chronites`!** |
| 14 | **Gene Converter Heaven** | `Gene Hunters L4 + Zal` | **17.9%** | 5–23–0 | 6.8 | **Up from `5.0%` (`+12.9%`!)** — beat `Reanimator Magic Tricks` `2–0` & **split `1–1` vs `Even Kingdom`**! |
| 15 | **Hand Destruction Sorcs** | `Sorcerers L4 + Zal` | **0.0%** | 0–28–0 | 4.9 | Pure hand-attack gimmick overrun by proactive boards |

---

## 2. Four Decisive Post-Coaching Signals for Balance Patch 1

1. **Machines (`85.7%–89.3%`, `4.7–4.8T`) Confirmed Ready for Surgical `3a` Trims:**
   - Even against a dramatically smarter AI field, `Drone Spam` and `Full Machines` sit at `85.7%–89.3%` in `< 5` turns—fully validating the gentle `3a` trims (`MC004` Drone Cannon `HP 4 → 3`, `MC013` Defender `Store 3 + S: Heal 1 HP`, `MC002` Jumpstart `Cost 1P`, holding `MC006` Firewall untouched).
2. **`Even Kingdom` (`75.0%`, with `Firestorm`) vs. `Andrea's Even Kingdom` (`64.3%`, without `Firestorm`) Isolates `KG001` Firestorm (`+10.7%` WR Delta!):**
   - Once Track 1 taught Even Kingdom to push `LV7–9` and fire `KG001 Firestorm` in `100%` (`12/12`) of drawn games, the `Firestorm` build opened a **`+10.7%` win-rate lead** over the non-`Firestorm` Even Kingdom build—directly confirming `3b` (`(Hand): Pay 2 → Pay 1` and `E (Exh)` bonus `1 DMG × kills` restricted to **cards only**).
3. **Spell-Themed Sorcerers (`9.4%` WR even with working `Mimic` & `Deconstructor` vs. `Minion Sorcs` `51.8%`) Confirms `3c` (`SR013` Numb + `SR015` Lockdown):**
   - Teaching the bot to copy enemy `6/6` bosses with `SR010 Mimic` and snipe buildings for `4 DMG` with `SR018 Deconstructor` lifted `Spell-Only Sorcs L4` from `2.8% → 9.4%` (`1–1` vs `Minion Sorcs`, `0–1–1` vs `Arena Ramp`), proving it genuinely needs `SR013 Numb` (`(Exh): Drain 1 → exhaust up to 3 minions with <=1 HP. Repliable`) and `SR015 Lockdown` (`L3, 1MP, SPD 2` cancel/silence + freeze).
4. **Gene Hunters (`GH2` Hybrids `50.0%` vs. Pure `GH L4` `17.9%–21.4%`) & `AR019` Dino Observation:**
   - Fixing `GENE_GR_ABSORB_BOARD` host directionality + Husk fuel buffering lifted `Full Gene Hunters` **8x (`2.5% → 21.4%`)** and `Gene Converter Heaven` **3.5x (`5.0% → 17.9%`)** (both splitting `1–1` with `Even Kingdom`!), while `SR2/GH2` and `CN2/GH2` held a rock-solid **`50.0%`** against the Top-6 Meta Gauntlet.
   - However, Pure `GH L4` (`17.9%–21.4%`) still trails midrange peers by ~20 points due to `A2`/`A3` setup tempo and fragile `LR3`/`LR4` bodies (`GH015 Roaming Researcher` `2 HP`, `GH024 Assimilating Amoeba` `A3, 0/1`, `GH013 Gene Converter` `-1 HP/DUR` self-tax), making gentle **card-only `LR3`/`LR4` buffs (`3d`)** well-supported if desired.
   - *Side note on `AR019` Desperation Dinosaur (`12B`):* `Arena Ramp` jumped to **`42.9%` WR** and tripled `8C` `Fan Favorite` casts (`peakCrowds = 4.9`), but `12B` still never assembled before Turn 8–9 in mixed Cheer/Boo lists (`6` untouched Crowds double-tapped = `12B`). Keeping `AR019` untouched for now per human-play experience, while noting `10B` as a future lever if human games ever echo it.
