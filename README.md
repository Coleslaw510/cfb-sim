# CFB Dynasty

A mobile-first **college football dynasty sim** that runs entirely in the browser: pick any of the **138 FBS programs**, play the real 2026 schedule week by week, chase a **12-team College Football Playoff**, and spend your coin haul in the **All-Time Shop** on real historical players until the roster is yours.

Pure static **HTML / CSS / JS** + JSON data — no build step, ready for GitHub Pages.

**Live:** [https://coleslaw510.github.io/cfb-sim/](https://coleslaw510.github.io/cfb-sim/) · **Game Matchup:** [matchup.html](https://coleslaw510.github.io/cfb-sim/matchup.html)

---

## What's new in this revamp

The whole app was rebuilt around a dark "broadcast" UI and a rewritten simulation core.

| Area | Before | Now |
|------|--------|-----|
| Game engine | Score drawn from a rating curve, stats invented around it | **Drive-by-drive causal sim** — points, yards, first downs, TOP and the box score all come from the same possessions |
| Favorites | Neutral 10-OVR favorites won ~88% | **79.7%** at 10 OVR, **87.3%** at 14 — upsets happen, blowouts still exist |
| Poll | Recency-weighted poll that ranked 7–5 teams in the top 15 | **Résumé poll** — wins, quality wins, SOS; extra losses are taxed |
| CFP seeding | Seeds 1–4 by poll order | **Seeds 1–4 = four highest-ranked conference champions** (the real rule), 5–8 host the first round |
| Bowls | 40 slots for ~81 eligible teams | **42 bowls with conference tie-ins**, no same-conference or rematch pairings — everyone eligible gets a bid |
| Schedule generator | Missed conference targets, same-week conflicts | Verified **828 games, 12 per team, 0 duplicate opponents, 0 same-week conflicts** across 2027–2031 |
| Shop lineup | Newest purchase forced to #1 | **Best OVR always starts**, at every position, regardless of purchase order |
| Shop access | Locked mid-season; cheapest player cost more than starting coins | Purchasable any time; **500 starting coins**, prices `15 + (ovr−39)² × 0.22` |
| Mobile | Broken top bar, no bottom nav | Sticky top bar, **5-tab bottom nav**, sheets, and thumb-sized controls |

---

## Playing a dynasty

The season screen is the hub:

- **Hero card** — your rank, record, conference record, current phase, and the next opponent (with its poll rank).
- **Action row** — `Sim Week N` (or the current postseason round), `Sim 4 weeks`, and `Sim rest of season`. Single-week sims open the box score automatically; bulk sims report back when they finish.
- **Schedule** — every game with result chips; click a played game for the full box score. Your next game is highlighted. Before the season starts you can **swap non-conference opponents** (the replaced team takes a bye; only teams free that week are offered).
- **Dynasty history** — archived seasons once you roll the year over.

Five tabs sit at the bottom on phones and under the top bar on desktop:

| Tab | Contents |
|-----|----------|
| **Season** | Hero, actions, last game, schedule, non-conference editor, history |
| **Team** | Ratings (with shop boost), full depth chart with starters, shop players on the roster |
| **League** | Conference standings (all 11 conferences) and the Top 25 |
| **Stats** | Team stat tiles + season leaders, FBS passing/rushing/receiving boards, best offenses and defenses |
| **Playoffs** | CFP picture (projection during the season, locked field after the CC games), bracket, and all 42 bowls |

The menu (top right) holds the **All-Time Shop**, **All-Time Board**, **How it works**, roster shortcut, change team, reset season, and full reset.

### Coins

Coins are earned from season goals and **carry across seasons and teams**. A completed year pays once (tracked per year so it can't double-pay):

| Goal | Coins |
|------|-------|
| Every win (baseline) | 10 each |
| 6 / 8 / 10 / 11 / 12 wins | 75 / 140 / 280 / 200 / 260 |
| Undefeated regular season | 500 |
| Conference championship game / win | 100 / 320 |
| Bowl appearance / win | 70 / 200 |
| CFP berth | 260 |
| Each CFP win | 200 |
| National championship | 1,200 |
| Finish Top 25 / Top 10 / #1 | 140 / 260 / 400 |
| Each win vs a Top 25 team | 60 |

### All-Time Shop

Real historical players only, ~1,315 across every FBS school, OVR 40–99 on the same scale as team ratings. Prices scale with OVR (`15 + (ovr−39)² × 0.22`): OVR 70 ≈ 226, 80 ≈ 385, 90 ≈ 587, 99 ≈ 807.

The shop opens sorted by **Biggest upgrade** (and filters to what you can afford when coins are tight), so the first card you see is a player who actually improves your lineup. Purchases are permanent and apply to your program only. They are inserted into the depth chart and **immediately re-sorted by OVR**, so buying a 92 when you already start a 96 makes the 92 the backup — the best player at each position always starts. Your team's offense/defense ratings get a boost proportional to the real lineup upgrade (weighted starter OVR delta × 1.6, capped at +18).

---

## Simulation engine

Every game is simulated **possession by possession** (`js/sim.js`):

1. Drive rates come from the two teams' `offense` and `defense` ratings:
   `pTD = 0.242 + edge × 0.066`, `pFG = 0.128 + edge × 0.007`, `pTO = 0.104 − edge × 0.007`, where `edge = (off − oppDef) / 10`.
2. Home field adds a small bump to the home offense (≈ 2.4 points); neutral-site games get none.
3. Each drive produces points, yards, a first down or two, and a quarter — so **quarters always sum to the final score** and the box score is a byproduct of the drives rather than a separate invention.
4. College OT: equal possessions from the 25; from the third period on, two-point tries only. No 10-point "OT" margins.
5. Leaders (pass/rush/rec) are drawn from the actual depth chart of each team, with the roster loaded for every FBS participant. Touchdowns are dealt out from the drive log, so the leader lines always add up to the team's score (`pass TD + rush TD = team TD`, receiving TD = passing TD).
6. Yardage is scaled to the real box-score range: about **410 total yards** per team (≈ 229 pass / 175 rush), 36 attempts, 1.3 turnovers and a 36% third-down rate.

Measured output: **~56 combined points** with **410 yards** a side, home teams win **56.9%** of even matchups (51.9% at a neutral site), and neutral favorites win **62.8 / 74.3 / 79.5 / 88.3 / 95.0%** at OVR gaps of 4 / 8 / 10 / 14 / 20.

RNG is seeded from `eventId + week + seasonSeed`, so a season replays identically until you reset it.

## Top 25

The poll is résumé-first (`CFBSim.computeTop25`):

```
resume = (winPct × 0.62 + qualityWins × 0.26 + SOS × 0.12) × (0.80 + 0.20 × prestige)

score  = resume × 100
       + confStrength × 4 + marginScore × 3 + remainingStrength × 2 + apSeed × 2
       + P4 hot/perfect bonuses + eyeTest
       − badLossPenalty × 8 − lossTax
```

`lossTax = max(0, losses − 2) × 3.2`, which is what keeps 7–5 teams out of the top 15. Quality wins are weighted by opponent OVR, P4 status, and opponent win percentage, with diminishing returns on volume. Preseason AP rank is only a nudge.

## Postseason

1. **Conference championships** — top two by conference standings in every conference with at least four teams (neutral site).
2. **CFP field (12)** — auto bids: ACC, Big Ten, Big 12 and SEC champions plus the best-ranked Group of Six team; then at-large by poll until 12.
3. **Seeds 1–4** are the four highest-ranked **conference champions** and get byes. Seeds 5–8 host the first round: 5v12, 6v11, 7v10, 8v9.
4. **Quarterfinals and semifinals** rotate through the Cotton, Fiesta, Orange, Peach, Rose and Sugar Bowls; then the CFP National Championship.
5. **Bowls** — every remaining team with six wins is placed into a 42-bowl pool with real conference tie-ins, skipping same-conference pairings and regular-season rematches. At-large bowls absorb any leftovers, so a typical season places every eligible team.

## Schedules

Season 1 uses the scraped **2026 ESPN slate** (892 games). Later seasons are generated (`CFBSim.generateSeasonSchedule`):

- Protected rivalries first (Michigan–Ohio State, Alabama–Auburn, Iowa–Iowa State, Texas–Oklahoma, USC–UCLA, Georgia–Florida, the Egg Bowl, and ~45 more; a few are neutral site).
- Conference game targets: **Big Ten / Big 12 / SEC 9**, **ACC 8** (17 teams), American / CUSA / MAC / Mountain West / Sun Belt **8**, **Pac-12 7**, Independents 0.
- Remaining slots filled with cross-conference FBS opponents, with an FCS tune-up only when the numbers require it.
- Games are assigned by per-week maximal matching, so no team ever plays twice in a week and no pairing repeats.

Verified across 2027–2031 and multiple seeds: **828 games, 138 teams, 12 games each, 0 duplicate opponents, 0 same-week conflicts**.

## Data

| What | Source |
|------|--------|
| Conferences & membership | `sports.core.api.espn.com` … `/seasons/2026/types/2/groups/80/children` |
| Team metadata & logos | `site.api.espn.com/apis/site/v2/sports/football/college-football/teams/{id}` |
| 2026 schedules | `…/teams/{id}/schedule?season=2026` (regular season only) |
| Rosters | `…/teams/{id}/roster` → `data/rosters/{id}.json` (lazy-loaded) |
| Player & team OVRs | TeamCrafters CFB27 published rosters, drop **10-02-26** |
| All-time shop | `data/alltime-players.json` (`scripts/build_alltime_catalog.py`) |

Rebuild:

```bash
python3 scripts/build_data.py
python3 scripts/integrate_teamcrafters_ovr.py
python3 scripts/build_alltime_catalog.py
python3 scripts/build_matchup_data.py
```

## Saves

Progress lives in `localStorage` under **`cfb-sim-2026-v9`**. Saves from `v1`–`v8` are migrated on first load (the old key is left in place as a backup). A full season is about **1.8 MB**; the key is rewritten after each week.

- **Reset season** clears the current year's games, keeps coins, shop players and history.
- **Start next season** archives the year, generates the new schedule, and keeps your roster and shop players.
- **Full reset** deletes everything in this browser.

## Game Matchup

Standalone tool for any two of the 138 FBS teams: home/away/neutral, ratings, roster previews, win probability, a single drive-sim box score, and a series mode (10 / 100 / 1,000 / 10,000 games) with head-to-head record, average score and margin distribution. Deep links: `matchup.html#a=iowa&b=ohio-state&site=home`.

## All-Time Board

Finish a season → **Submit to board** on the recap. The entry is saved locally immediately; confirming the prefilled GitHub issue (label `leaderboard`) lets an Action merge it into [`data/leaderboard.json`](data/leaderboard.json) for everyone.

## Limitations

- No play-by-play, injuries, weather, or coaching.
- Rosters do not age yet — the shop is the progression system by design.
- The Top 25 is a homemade résumé poll, not AP or CFP committee voters.
- Bowl tie-ins are approximate; brand size does not decide bowl placement.
- Logo hotlinking depends on the ESPN CDN.

## License / attribution

Schedules, rosters, team names and logos © ESPN and their respective owners. CFB27-style overalls sourced from published TeamCrafters roster pages. Unofficial fan project for personal/educational use.
