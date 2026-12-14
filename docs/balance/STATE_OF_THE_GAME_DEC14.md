# Remnants TCG — State of the Game Balance Review (Dec 14, 2026)

> **Baseline:** `main` @ `b065edc` (All `270` playable cards + `16` Rules cards; **Balance Patch 1 & Balance Patch 2** live; **86 bundled playtest decks**; **`champion` AI (`Gen-049` + Round 3 tactical playbooks)**).
> **Fresh Benchmark Volume:** **`1,968` matches** (`840` symmetric Core-15 round-robin games + `840` games across `28` flagship Pure-L4/Hybrid/Zal decks vs Core-15 + `288` games across two 4-faction Launch Format pools) with **`0` engine errors, `0` stuck states, and `0` invariant violations** (plus `5,028` overnight Zal campaign games).

---

## 1. Macro Health: Game Clock, First-Player Advantage & Stall Rate

Across the **`840`-game symmetric Core-15 round-robin** (`15` decks × `14` opponents × `4` seeds × `P1`/`P2` = `112` games per deck):

| Metric | Current Value (`b065edc`) | Target / Benchmark | Assessment |
| :--- | :---: | :---: | :--- |
| **First-Player (`P1`) Win %** | **`52.1%`** *(53.2% of decided)* | `50%–54%` | **Very Healthy.** Minimal coin-flip skew overall; proactive swarms (`Drone Spam`, `Minion Sorcs`, `Full GH`) gain `+11%` to `+18%` on `P1`, while reactive/ramp lists (`Even Kingdom`, `Full Chronites`, `Arena Ramp`) sit flat or slightly `P2`-favored. |
| **Second-Player (`P2`) Win %** | **`45.8%`** *(46.8% of decided)* | `46%–50%` | Healthy counter-play via Reply Windows and unexhausted turn-initiative swings. |
| **Turn-40 Draw / Stall Rate** | **`2.0%`** *(`0.4%` excl. legacy `#14`)* | `< 2.0%` | **Solved.** `14` of the `17` draws came from pre-Patch-2 `#14 Full Zal`; across the other 14 Core decks, only `3 / 728` games (`0.4%`) hit Turn 40. |
| **Game Length (`p25 / Median / Mean / p75`)** | **`5 / 7 / 9.07 / 10` turns** | `4–6` proactive; `7–12` digital midrange/control | **Hits Digital Target.** Fast decks close on Turns `5–6`; midrange on Turns `7–9`; dedicated scale/control lists (`Enshroud + Reconstitute`, `Tired Tribal`, `Pure 0-Loyalty Zal`, `RA2/MC2`) reach Turns `10–15` without stalling forever. |

---

## 2. Core-15 Symmetric Round-Robin Leaderboard (`840` Games, `112` Games/Deck)

| Rank | CSV # | Core-15 Deck | Declared Loyalty | Overall WR | Record (`W-L-D`) | `P1` WR | `P2` WR | Avg Turns | Tier & Diagnostic Note |
| :---: | :---: | :--- | :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **1** | `#7` | **`Drone Spam`** | `Machines L4 + Zal` | **`85.7%`** | `96-16-0` | `94.6%` | `76.8%` | `5.8` | **S+.** Split `4-4` with `Full Machines`, `Agro Arena KG`, & `Kingdom Chronites`; swept slow decks. |
| **2** | `#10` | **`Full Machines`** | `Machines L4` | **`83.9%`** | `94-17-1` | `89.3%` | `78.6%` | `6.6` | **S.** Down from `94.6%` pre-`1-DMG` `Drone Cannon`; still beats `Even Kingdom` `7-0-1`. |
| **3** | `#3` | **`Agro Arena Kingdom`** | `Arena L3 / Kingdom L1` | **`77.7%`** | `87-25-0` | `82.1%` | `73.2%` | `8.0` | **S.** Quiet standout: `4-4` vs `Drone Spam`, `5-3` vs `Even Kingdom`, `5-3` vs `Kingdom Chronites`! |
| **4** | `#8` | **`Kingdom Chronites`** | `Kingdom L2 / Chronites L2` | **`76.8%`** | `86-26-0` | `82.1%` | `71.4%` | `7.0` | **S.** `4-4` vs `Drone Spam`, `7-1` vs `Even Kingdom`, `6-2` vs `Andrea's Even Kingdom`. |
| **5** | `#12` | **`Andrea's Even Kingdom`** | `Kingdom L4` | **`73.2%`** | `82-30-0` | `76.8%` | `69.6%` | `8.8` | **S-.** `4-4` mirror vs `Even Kingdom`, `3-5` vs `Full Machines`, `4-4` vs `Agro Arena KG`. |
| **6** | `#1` | **`Even Kingdom`** | `Kingdom L4` | **`70.5%`** | `79-32-1` | `71.4%` | `69.6%` | `8.3` | **S-.** Rock-steady (`1.8%` P1/P2 gap!); checked cleanly by `Machines` and `CN2/KG2`. |
| **7** | `#13` | **`Full Chronites`** | `Chronites L4` | **`58.9%`** | `66-45-1` | `58.9%` | `58.9%` | `9.0` | **A.** `0.0%` P1/P2 skew; beats `Kingdom Chronites` `6-2` and `Minion Sorcs` `5-3`. |
| **8** | `#5` | **`Minion Sorcs`** | `Sorcerers L4` | **`55.4%`** | `62-49-1` | `64.3%` | `46.4%` | `9.6` | **A-.** Healthy midrange gatekeeper (`2-6` vs `Even Kingdom`, `7-1` vs `Reanimators`). |
| **9** | `#11` | **`Arena Ramp`** | `Arena L4` | **`35.7%`** | `40-69-3` | `33.9%` | `37.5%` | `10.6` | **B-.** Higher on `P2`; stronger in human hands via multi-turn Crowd-floating into `Dinosaur`. |
| **10** | `#15` | **`Full Gene Hunters`** | `Gene Hunters L4` | **`35.7%`** | `40-68-4` | `44.6%` | `26.8%` | `10.5` | **B-.** Upgraded pure `GH L4` lists (`#52`, `#62`) reach **`46.7%`**. |
| **11** | `#14` | **`Full Zal`** *(Legacy)* | `0-Loyalty Zal` | `25.9%` | `29-69-14` | `21.4%` | `30.4%` | `17.6` | **Legacy List.** Superseded by `#75 Pure 0-Loyalty Barracks/Monument/Teleporter` (`43.3%–60.0%`). |
| **12** | `#9` | **`Full Reanimators`** | `Reanimators L4` | `23.2%` | `26-82-4` | `26.8%` | `19.6%` | `10.2` | **C+.** Pure `RA L4` peaks at `36.7%` (`#22`) under bots, while `RA2` hybrids hit `63.3%–81.3%`. |
| **13** | `#4` | **`Reanimator Magic Tricks`** | `Reanimators L4 + Zal` | `16.1%` | `18-91-3` | `17.9%` | `14.3%` | `8.8` | **Legacy List.** `6`-card start (`L4 + Zal`) + highlanders; outperformed by `#51` (`31.7%`) & `#83` (`73.3%`). |
| **14** | `#2` | **`Gene Converter Heaven`** | `Gene Hunters L4 + Zal` | `14.3%` | `16-96-0` | `17.9%` | `10.7%` | `8.0` | **Legacy List.** `6`-card start + `A2 Gene Converter` fragility; No-Zal `#53` (`31.7%`) & `#80` (`73.3%`) fix this. |
| **15** | `#6` | **`Hand Destruction Sorcs`** | `Sorcerers L4 + Zal` | `1.8%` | `2-108-2` | `0.0%` | `3.6%` | `7.1` | **Obsolete List.** `6`-card start + zero proactive win condition; `#82` (`80%`) & `#55` (`60%`) show true SR power. |

> [!NOTE]
> **Interpreting Core-15 Win Rates:** Four original Core-15 lists (`#6` at `1.8%`, `#2` at `14.3%`, `#4` at `16.1%`, `#14` at `25.9%`) are early unrefined `L4 + Zal` (`6`-card starting hand) or zero-wincon brews that donate free wins to proactive decks. A `70%–80%` win rate *against Core-15* corresponds to roughly **`50%–62%` against polished Tier-1/Tier-2 peers** (as confirmed in our Top-8 Gauntlet and Launch Pool round-robins).

---

## 3. All-8-Factions True Ceiling Audit (Best Pure L4 vs. Best Hybrid / `+Zal`)

Combining Suite A and Suite B (`28` flagship decks from `#16`–`#85` tested against the exact same Core-15 field) reveals the **true competitive state of all 8 factions**:

| Faction | Best Pure `L4` Archetype (vs Core-15) | Best Hybrid / `+Zal` Archetype (vs Core-15) | Faction Health Verdict |
| :--- | :--- | :--- | :--- |
| **Machines** | **`#20 Zapper, Striker & Firewall Grid` (`90.0%`)** · `#10 Full Machines` (`83.9%`) · `#21 Nuclear/Infiltrator` (`76.7%`) | **`#7 Drone Spam` (`85.7%`)** · `#85 MC3 + Zal` (`83.3%`) · `#69 SR2/MC2` (`83.3%`) | **Strongest Overall Faction (`S+`).** Three distinct `77%–90%` builds; `Collector + Zapper (5/5, 3 DMG) + Striker + MCR01 [L3]` remain top of the food chain. |
| **Chronites** | **`#13 Full Chronites` (`58.9%`)** · `#65 Prism/Extend/Expand` (`56.7%`) · `#28 Phoenix/Shooting Star` (`50.0%`) | **`#73 CN3/SR1 Contract + Prism` (`96.7%`, `29-1-0`)** · `#81 CN2/KG2 +Zal` (`80.0%`) · `#82 CN2/SR2 +Zal` (`80.0%`) | **Pure `L4` Ideal (`A`), Hybrid Multiplier `#1` (`S+`).** `CNR01 [L2]` (`+1 Draw` + Past-row `C Use` sniping + direct Future face) + `CN031 Chronite Prism` is the strongest 2-point splash in the game. |
| **Kingdom** | **`#16 Noble Cavalry & Ramp` (`73.3%`)** · `#12 Andrea's Even KG` (`73.2%`) · `#1 Even KG` (`70.5%`) · `#17 Keep Legion` (`53.3%`) | **`#59 SR2/KG2 Fireball/Mage/Conjure` (`80.0%`)** · `#81 CN2/KG2 +Zal` (`80.0%`) · `#3 Agro AR3/KG1` (`77.7%`) | **Healthy Benchmark Anchor (`S-`).** Strong, fair, interactive, and cleanly checked by fast swarms and `CN` snipers. |
| **Sorcerers** | **`#55 15-Spell Overload/Wraith/Construct` (`60.0%`)** · `#5 Minion Sorcs` (`55.4%`) · `#63 Enshroud + Reconstitute` (`46.7%`) | **`#73 CN3/SR1` (`96.7%`)** · **`#69 SR2/MC2` (`83.3%`)** · **`#59 SR2/KG2` (`80.0%`)** · `#84 SR2/KG2 +Zal` (`70.0%`) | **Healthy Pure Spell Identity (`A`), Premier Support Faction (`S+`).** `SR018 Deconstructor` (`L1`), `SR006 Conjure` (`L2`), and `SRR01 [L2] GS` tutor supercharge every partner. |
| **Arena** | **`#24 Solo Champion, Give Prize & Encore` (`50.0%`)** · `#25 Rile Crowd & Dino` (`40.0%`) · `#11 Arena Ramp` (`35.7%`) | **`#3 Agro AR3/KG1` (`77.7%`)** · `#9-05 AR2/CN2 +Zal` (`70.0%`) · `#71 AR2/CN2 Beverage` (`66.7%`) · `#60 SR2/AR2` (`63.3%`) | **Healthy Tempo/Hybrid Faction (`A+`).** Proactive Arena (`AR3/KG1`, `Solo Champ`, `Tired + Beverage`) is super strong; slow `12B` `Arena Ramp` has higher human ceiling than bot ceiling. |
| **Gene Hunters** | **`#52 Pure Cacupine, Beever & Researcher` (`46.7%`)** · **`#62 Human 2-Starter Husk & Lifeform` (`46.7%`)** | **`#80 GH2/MC2 +Zal Chimera & Raptortoise` (`73.3%`, `4-0` vs `Drone Spam`)** · `#56 GH3/SR1` (`45.8%`) | **Good & Rising (`B+` Pure, `A+` Hybrid).** Lore-accurate cross-faction splice design shines; `Raptortoise` (`Take 1 less damage`) now hard-counters `1-DMG` `Drone Cannon`! |
| **Reanimators** | **`#22 Summoning Stone & Cadaver Blitz` (`36.7%`)** · `#23 Necronomicon & King` (`26.7%`) · `#9 Full RA` (`23.2%`) | **`#83 RA2/MC2 +Zal Immortal Chimera` (`73.3%`)** · `#72 RA2/MC2 Living Zapper` (`63.3%`) · **`#35 SR2/RA2` (`81.3%` in Pool A!)** | **Split Identity (`C+` Pure `L4` in Bot Play vs `S-` `RA2` Hybrid).** `RAR01`'s `2 Reanimators cards from hand/turn` cap throttles Pure `RA L4` bots, while `RA2` (`Living` granted to partner minions, uncapped partner hand plays!) is top-tier. |
| **Zal** | **`#75 Pure 0-Loyalty Barracks, Monument & Teleporter` (`43.3%–60.0%`)** · `#78 0-Loyalty Merchant L0-Titans` (`46.7%`) | **`#76 0-Loyalty Purity` (`66.7%`)** · **`#77 1/1/1/1 Purity` (`66.7%`)** · `#85 MC3 +Zal` (`83.3%`) · `#81–#82` (`80.0%`) | **Great Post-Patch-2 Spot (`A / S-`).** `Purity`, `Monument`, `Monolith`, `Manipulate`, `Merchant`, `Teleporter`, and `Chimera` all have distinct, healthy homes. |

---

## 4. Top 4 Balance Points of Interest & Watchlist Moving Forward

1. **`CN3/SR1 Contract, Chronite Prism & Deconstructor` (`#73` — `96.7%`, `29-1-0`, AvgT `5.8`):**
   - Currently the single highest-scoring deck in the 86-deck catalog. Combining `CNR01 [L2]` (`+1 Draw`) with `0`-cost `CN057 Respawner`, `1CN` `CN001 Fledgling Chronite`, `1CN` `CN027 Chronite Looper`, `CN031 Chronite Prism` (repeatable player/board burn per 3 plays), `CN004 Contract` (`-2 DUR`), and `SR018 Deconstructor` (`4 DMG` to buildings) creates an ultra-consistent 5.8-turn tempo-burn clock that also deletes buildings. **Watch closely in human playtesting** (`CN031 Chronite Prism` or `CNR01 [L2]` `+1 Draw` are the primary drivers).
2. **`MC L4: Zapper, Striker & Firewall Grid` (`#20` — `90.0%`, `27-3-0`) & `Drone Spam` (`#7` — `85.7%`):**
   - `MC004 Drone Cannon` (`2 → 1` DMG) fixed `Full Machines` (`94.6% → 76.8%–83.9%` vs Core-15, and **`59.4%`** against peer Tier-1/2 decks in Launch Pool B!), proving Machines *can* sit in healthy parity when opponents pack interaction (`SR2/KG2`, `SR2/AR2 Maneater`, `GH2/MC2 Raptortoise`).
   - Within Machines, **`MC017 Zapper` (`2M 4P`, `5/5`, `Store 4`, `G/R Exh: Discharge 3 → 3 DMG to a card`)** + **`MC001 Collector`** (`1M`, `Store 4`, `+3P`) is now the true backbone of both `#20` (`90.0%`) and `#69 SR2/MC2` (`83.3%`), while **`MC021 Pylon`** (`-/4`, `+1 ATK`) carries `Drone Spam`.
3. **Pure `Reanimators L4` (`23%–37%`) vs. `Reanimators [L2]` Hybrids (`63%–81%`):**
   - Worth testing in human play whether Pure `RA L4` is genuinely held back by `RAR01`'s `2 Reanimators cards from hand/turn` cap (which doesn't penalize `RA2` hybrids playing partner-faction cards!) or primarily by bot multi-turn graveyard sequencing. If Pure `RA L4` feels choked in human play too, lowering `RAR01`'s `S (Auto)` threshold from `every 8 cards in your discard -> +1 RA hand play` to `every 6 cards` (or `[L4] you may play 3 Reanimators cards from hand each turn`) would buff **only Pure `RA L3–L4`** without buffing `RA2` hybrids!
4. **Retiring / Refreshing the 4 Obsolete Core-15 Outliers (`#6`, `#2`, `#4`, `#14`):**
   - Whenever you're ready, upgrading or replacing `#6 Hand Destruction Sorcs` (`1.8%`), `#2 Gene Converter Heaven` (`14.3%`), `#4 Reanimator Magic Tricks` (`16.1%`), and `#14 Full Zal` (`25.9%`) with their post-Patch-2 modern counterparts (`#55`/`#63`, `#53`, `#51`, `#75`) will make the `Core-15` benchmark an even sharper mirror of real human meta play.
