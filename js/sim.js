/* CFB simulation engine — drive-based games, postseason, schedule generation */
(function (global) {
  "use strict";

  const FIRST_NAMES = ["Jaylen","Marcus","Tyler","Cam","Jordan","Malik","Noah","Isaiah","Cole","Dylan","Brayden","Jalen","Xavier","Aiden","Carson","Miles","Kaiden","Bryce","Devin","Riley","Owen","Eli","Caleb","Nate","Chris","Jake","Hunter","Logan","Quinn","Austin"];
  const LAST_NAMES = ["Williams","Johnson","Brown","Davis","Miller","Wilson","Moore","Taylor","Anderson","Thomas","Jackson","White","Harris","Martin","Thompson","Garcia","Martinez","Robinson","Clark","Lewis","Lee","Walker","Hall","Allen","Young","King","Wright","Scott","Green","Baker","Adams","Nelson","Carter","Mitchell","Perez","Roberts","Turner","Phillips","Campbell","Parker"];

  const POWER4 = new Set(["1", "4", "5", "8"]); // ACC, Big 12, Big Ten, SEC
  const G6 = new Set(["151", "12", "15", "17", "9", "37"]); // American, CUSA, MAC, MW, Pac-12, Sun Belt
  const INDEPENDENT = "18";
  const NOTRE_DAME = "87";

  /* ------------------------------------------------------------------ */
  /* RNG + math helpers                                                  */
  /* ------------------------------------------------------------------ */

  function mulberry32(a) {
    return function () {
      let t = (a += 0x6d2b79f5);
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hashSeed(str) {
    let h = 2166136261;
    const s = String(str);
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function clamp(n, lo, hi) {
    return Math.max(lo, Math.min(hi, n));
  }

  function gauss(rng) {
    // Box–Muller, clamped to keep tails sane
    const u = Math.max(1e-9, rng());
    const v = Math.max(1e-9, rng());
    return clamp(Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v), -3, 3);
  }

  function pickName(rng) {
    const f = FIRST_NAMES[Math.floor(rng() * FIRST_NAMES.length)];
    const l = LAST_NAMES[Math.floor(rng() * LAST_NAMES.length)];
    return f + " " + l;
  }

  /** Normalize ESPN class year (FR/SO/JR/SR/RS…). */
  function normalizeClass(c) {
    if (!c) return "";
    const u = String(c).trim().toUpperCase();
    if (/^(FR|SO|JR|SR|RS)$/.test(u)) return u;
    if (u.startsWith("RS-") || u.startsWith("RS ")) {
      const rest = u.replace(/^RS[\s-]+/, "");
      if (/^(FR|SO|JR|SR)$/.test(rest)) return "RS-" + rest;
      return "RS";
    }
    if (u.includes("FRESH")) return "FR";
    if (u.includes("SOPH")) return "SO";
    if (u.includes("JUNIOR")) return "JR";
    if (u.includes("SENIOR")) return "SR";
    if (u.includes("REDSHIRT")) return "RS";
    return u.slice(0, 6);
  }

  /** Resolve a depth-chart player { name, class, ovr }; fall back to generic. */
  function depthPlayer(roster, pos, slot, rng) {
    if (roster && roster.depth && roster.players) {
      const idxs = roster.depth[pos] || [];
      const tryIdx = (i) => {
        const p = roster.players[i];
        if (!p) return null;
        return { name: p.n, class: normalizeClass(p.c), ovr: p.ovr != null ? Number(p.ovr) : null };
      };
      if (idxs[slot] != null) {
        const hit = tryIdx(idxs[slot]);
        if (hit) return hit;
      }
      for (let i = 0; i < idxs.length; i++) {
        const hit = tryIdx(idxs[i]);
        if (hit) return hit;
      }
    }
    return { name: pickName(rng), class: "", ovr: null };
  }

  /* ------------------------------------------------------------------ */
  /* Game simulation                                                     */
  /* ------------------------------------------------------------------ */

  /**
   * Drive rates from offense vs defense (ratings ~40–99, centered near 75).
   * 10 rating points of edge ≈ 7 points on the scoreboard.
   * HFA is applied as a small bump to the home offense only (~2.3 pts).
   */
  function driveRates(off, def, hfa) {
    const edge = (Number(off || 75) - Number(def || 75)) / 10;
    const pTD = clamp(0.242 + edge * 0.066 + (hfa || 0) * 0.024, 0.09, 0.60);
    const pFG = clamp(0.128 + edge * 0.007 + (hfa || 0) * 0.004, 0.05, 0.22);
    const pTO = clamp(0.104 - edge * 0.007, 0.045, 0.17);
    return { pTD, pFG, pTO };
  }

  function quarterForDrive(i, drives, rng) {
    const base = Math.min(4, Math.floor((i * 4) / Math.max(1, drives)) + 1);
    const roll = rng();
    if (roll < 0.08 && base > 1) return base - 1;
    if (roll > 0.94 && base < 4) return base + 1;
    return base;
  }

  /** One team's offensive afternoon: points, yards, turnovers, quarter splits. */
  function runOffense(team, oppDef, opts) {
    const rng = opts.rng;
    const drives = opts.drives;
    const hfa = opts.hfa || 0;
    const rates = opts.rates || driveRates(team.offense, oppDef.defense, hfa);
    const quarters = [0, 0, 0, 0];
    let points = 0;
    let tds = 0;
    let fgs = 0;
    let turnovers = 0;
    let ints = 0;
    let fumbles = 0;
    let passYds = 0;
    let rushYds = 0;
    let plays = 0;
    let sacks = 0;
    const passBias = clamp(0.56 + (rng() - 0.5) * 0.14 + (Number(team.offense || 75) - 75) * 0.002, 0.44, 0.70);

    for (let i = 0; i < drives; i++) {
      const q = quarterForDrive(i, drives, rng);
      const roll = rng();
      const start = 20 + Math.floor(rng() * 22); // own 20–41
      let gained = 0;
      let pts = 0;

      if (roll < rates.pTD) {
        gained = 100 - start + Math.floor(rng() * 6);
        pts = 7;
        tds += 1;
      } else if (roll < rates.pTD + rates.pFG) {
        gained = 32 + Math.floor(rng() * 22);
        pts = 3;
        fgs += 1;
      } else if (roll < rates.pTD + rates.pFG + rates.pTO) {
        gained = 8 + Math.floor(rng() * 26);
        turnovers += 1;
        if (rng() < 0.56) ints += 1;
        else fumbles += 1;
      } else if (roll < rates.pTD + rates.pFG + rates.pTO + 0.08) {
        gained = 18 + Math.floor(rng() * 24); // turnover on downs
      } else {
        gained = 14 + Math.floor(rng() * 26); // punt
      }

      // Big plays: every drive gets a little extra variance. The 0.78 keeps
      // team totals near the ~400 yards a real offense puts up per game.
      gained = Math.max(0, Math.round(gained * (0.88 + rng() * 0.28) * 0.78));
      const passShare = clamp(passBias + (rng() - 0.5) * 0.22, 0.34, 0.82);
      passYds += Math.round(gained * passShare);
      rushYds += gained - Math.round(gained * passShare);
      plays += Math.round(2.6 + gained / 11 + rng() * 3);
      if (rng() < 0.16) sacks += 1;
      points += pts;
      quarters[q - 1] += pts;
    }

    // Safeties (rare) and tiny score corrections to keep totals believable
    if (rng() < 0.035) {
      points += 2;
      quarters[Math.floor(rng() * 4)] += 2;
    }

    const ypa = clamp(6.4 + (rng() - 0.5) * 2.2, 4.6, 11.5);
    const passAtt = clamp(Math.round(passYds / ypa), 14, 56);
    const compPct = clamp(0.60 + (rng() - 0.5) * 0.14, 0.44, 0.78);
    const completions = clamp(Math.round(passAtt * compPct), 6, passAtt - 1);
    const ypc = clamp(4.1 + (rng() - 0.5) * 1.6, 2.6, 7.0);
    const rushAtt = clamp(Math.round(rushYds / ypc), 16, 52);
    const thirdDownAtt = clamp(Math.round(9 + rng() * 8), 8, 18);
    const thirdDownConv = clamp(
      Math.round(thirdDownAtt * clamp(0.34 + (points - 24) * 0.004 + (rng() - 0.5) * 0.16, 0.18, 0.68)),
      1,
      thirdDownAtt
    );

    return {
      points,
      quarters,
      tds,
      fgs,
      turnovers,
      ints,
      fumbles,
      passYds,
      rushYds,
      totalYds: passYds + rushYds,
      passAtt,
      completions,
      rushAtt,
      plays,
      sacks,
      thirdDownAtt,
      thirdDownConv,
      passBias,
    };
  }

  function leadersFor(roster, off, oppDef, rng) {
    const qb = depthPlayer(roster, "QB", 0, rng);
    const rb1 = depthPlayer(roster, "RB", 0, rng);
    const rb2 = depthPlayer(roster, "RB", 1, rng);
    const wr1 = depthPlayer(roster, "WR", 0, rng);
    const wr2 = depthPlayer(roster, "WR", 1, rng);
    const wr3 = depthPlayer(roster, "WR", 2, rng);
    const te1 = depthPlayer(roster, "TE", 0, rng);

    // Touchdowns come straight from the drive log so the leader lines always
    // reconcile with the final score instead of being re-guessed from points.
    const totalTds = Math.max(0, off.tds || 0);
    const tdPassShare = clamp(0.5 + (off.passBias - 0.56) * 1.25 + (rng() - 0.5) * 0.18, 0.2, 0.9);
    const passTds = clamp(Math.round(totalTds * tdPassShare), 0, totalTds);
    const rushTds = totalTds - passTds;

    function splitTds(n, weights) {
      const out = weights.map(() => 0);
      const sum = weights.reduce((a, b) => a + b, 0);
      for (let i = 0; i < n; i++) {
        let r = rng() * sum;
        let placed = false;
        for (let j = 0; j < weights.length; j++) {
          r -= weights[j];
          if (r <= 0) {
            out[j] += 1;
            placed = true;
            break;
          }
        }
        if (!placed) out[out.length - 1] += 1;
      }
      return out;
    }
    const recTds = splitTds(passTds, [0.36, 0.25, 0.23, 0.16]);
    const rushTdSplit = splitTds(rushTds, [0.56, 0.29, 0.15]);

    const rush1 = Math.round(off.rushYds * (0.54 + rng() * 0.16));
    const rush2 = Math.max(0, off.rushYds - rush1 - Math.round(rng() * 16));
    const qbRush = Math.max(0, Math.round(rng() * 22 - 6));

    const share1 = 0.26 + rng() * 0.12;
    const share2 = 0.15 + rng() * 0.09;
    const share3 = 0.09 + rng() * 0.07;
    const shareTE = 0.08 + rng() * 0.07;
    const rec1 = Math.round(off.passYds * share1);
    const rec2 = Math.round(off.passYds * share2);
    const rec3 = Math.round(off.passYds * share3);
    const recTE = Math.round(off.passYds * shareTE);

    const recv = [
      { name: wr1.name, class: wr1.class, rec: clamp(Math.round(off.completions * (0.24 + rng() * 0.1)), 1, 14), yds: rec1, td: recTds[0] },
      { name: wr2.name, class: wr2.class, rec: clamp(Math.round(off.completions * (0.17 + rng() * 0.08)), 1, 12), yds: rec2, td: recTds[1] },
      { name: te1.name, class: te1.class, rec: clamp(Math.round(off.completions * (0.13 + rng() * 0.07)), 1, 9), yds: recTE, td: recTds[2] },
      { name: wr3.name, class: wr3.class, rec: clamp(Math.round(off.completions * (0.10 + rng() * 0.06)), 0, 8), yds: rec3, td: recTds[3] },
    ]
      .map((p) => (p.td > p.rec ? Object.assign({}, p, { rec: p.td }) : p))
      .filter((p) => p.rec > 0 || p.td > 0);

    return {
      passing: {
        name: qb.name,
        class: qb.class,
        comp: off.completions,
        att: off.passAtt,
        yds: off.passYds,
        td: passTds,
        int: off.ints,
      },
      rushing: [
        { name: rb1.name, class: rb1.class, att: Math.round(off.rushAtt * 0.58), yds: rush1, td: rushTdSplit[0] },
        { name: rb2.name, class: rb2.class, att: Math.max(2, off.rushAtt - Math.round(off.rushAtt * 0.58) - 3), yds: rush2, td: rushTdSplit[1] },
        { name: qb.name, class: qb.class, att: Math.max(2, Math.round(off.rushAtt * 0.12)), yds: qbRush, td: rushTdSplit[2] },
      ],
      receiving: recv,
      defense: null,
    };
  }

  function formatTOP(minutes) {
    const m = Math.floor(minutes);
    const s = Math.floor((minutes - m) * 60);
    return m + ":" + String(s).padStart(2, "0");
  }

  function simulateCollegeOT(homeExp, awayExp, rng) {
    function possessionPoints(offenseExp, defenseExp) {
      const edge = (offenseExp - defenseExp) * 0.012;
      const pScore = clamp(0.78 + edge, 0.55, 0.92);
      const pTdGivenScore = clamp(0.62 + edge * 0.5, 0.45, 0.78);
      const r = rng();
      if (r < pScore * pTdGivenScore) return 7;
      if (r < pScore) return 3;
      return 0;
    }
    function twoPoint(offenseExp, defenseExp) {
      const edge = (offenseExp - defenseExp) * 0.01;
      return rng() < clamp(0.42 + edge, 0.28, 0.58) ? 2 : 0;
    }
    let home = 0;
    let away = 0;
    let period = 0;
    const score = { home: { td: 0, fg: 0 }, away: { td: 0, fg: 0 } };
    while (period < 12) {
      period += 1;
      if (period <= 2) {
        const h = possessionPoints(homeExp, awayExp);
        const a = possessionPoints(awayExp, homeExp);
        home += h;
        away += a;
        if (h === 7) score.home.td += 1;
        else if (h === 3) score.home.fg += 1;
        if (a === 7) score.away.td += 1;
        else if (a === 3) score.away.fg += 1;
      } else {
        home += twoPoint(homeExp, awayExp);
        away += twoPoint(awayExp, homeExp);
      }
      if (home !== away) break;
    }
    if (home === away) home += 2;
    return { home, away, periods: period, score };
  }

  function simulateGame(homeTeam, awayTeam, meta) {
    meta = meta || {};
    const seed = hashSeed(String(meta.eventId) + "|" + String(meta.week) + "|" + String(meta.seasonSeed || 0));
    const rng = mulberry32(seed);

    const neutral = !!meta.neutralSite;
    const hfa = neutral ? 0 : 1;

    let homeRates, awayRates;
    if (meta.homeExp != null && meta.awayExp != null) {
      // Matchup mode: drive rates derived from an external points projection
      const expToRates = (exp) => {
        const perDrive = clamp(Number(exp), 5, 55) / 12.5;
        const pFG = 0.12;
        const pTD = clamp((perDrive - pFG * 3) / 7, 0.06, 0.55);
        return { pTD, pFG, pTO: 0.10 };
      };
      homeRates = expToRates(meta.homeExp);
      awayRates = expToRates(meta.awayExp);
    } else {
      homeRates = driveRates(homeTeam.offense, awayTeam.defense, hfa);
      awayRates = driveRates(awayTeam.offense, homeTeam.defense, 0);
    }

    // Pace: shared game tempo, so both teams' drive counts move together
    const pace = 0.95 + rng() * 0.12;
    const homeDrives = clamp(Math.round((11 + rng() * 3) * pace), 9, 16);
    const awayDrives = clamp(Math.round((11 + rng() * 3) * pace), 9, 16);

    const homeOff = runOffense(homeTeam, awayTeam, { rng, drives: homeDrives, hfa, rates: homeRates });
    const awayOff = runOffense(awayTeam, homeTeam, { rng, drives: awayDrives, hfa: 0, rates: awayRates });

    // Overtime: equal possessions, no "lost by 10 in OT"
    let ot = false;
    let otPeriods = 0;
    const homeExpPts = homeOff.points;
    const awayExpPts = awayOff.points;
    if (homeOff.points === awayOff.points) {
      ot = true;
      const otResult = simulateCollegeOT(homeExpPts, awayExpPts, rng);
      homeOff.points += otResult.home;
      awayOff.points += otResult.away;
      // keep the drive log honest: OT touchdowns and field goals count too
      homeOff.tds += otResult.score.home.td;
      homeOff.fgs += otResult.score.home.fg;
      awayOff.tds += otResult.score.away.td;
      awayOff.fgs += otResult.score.away.fg;
      otPeriods = otResult.periods;
    }

    // Time of possession from plays (both sides sum to 60:00)
    const totalPlays = homeOff.plays + awayOff.plays || 1;
    const homeMinutes = clamp(30 + ((homeOff.plays - awayOff.plays) / totalPlays) * 22 + gauss(rng) * 1.5, 22, 38);

    function statsFor(off, oppOff, minutes) {
      return {
        points: off.points,
        quarters: off.quarters,
        tds: off.tds,
        fgs: off.fgs,
        totalYds: off.totalYds,
        passYds: off.passYds,
        rushYds: off.rushYds,
        passAtt: off.passAtt,
        completions: off.completions,
        rushAtt: off.rushAtt,
        turnovers: off.turnovers,
        interceptions: off.ints,
        fumblesLost: off.fumbles,
        sacks: oppOff.sacks,
        thirdDownConv: off.thirdDownConv,
        thirdDownAtt: off.thirdDownAtt,
        firstDowns: clamp(Math.round(off.totalYds / 17 + (rng() - 0.5) * 4), 8, 34),
        timeOfPoss: formatTOP(minutes),
      };
    }

    const homeY = statsFor(homeOff, awayOff, homeMinutes);
    const awayY = statsFor(awayOff, homeOff, 60 - homeMinutes);

    const homeLeaders = leadersFor(meta.homeRoster || null, homeOff, awayOff, rng);
    const awayLeaders = leadersFor(meta.awayRoster || null, awayOff, homeOff, rng);

    return {
      eventId: meta.eventId,
      week: meta.week,
      label: meta.label || null,
      bowl: meta.bowl || null,
      round: meta.round || null,
      neutralSite: neutral,
      ot,
      otPeriods,
      homeId: homeTeam.id,
      awayId: awayTeam.id,
      homeScore: homeOff.points,
      awayScore: awayOff.points,
      homeStats: homeY,
      awayStats: awayY,
      homeLeaders,
      awayLeaders,
    };
  }

  /* ------------------------------------------------------------------ */
  /* Records, poll, standings                                            */
  /* ------------------------------------------------------------------ */

  function teamRecord(results, teamId, opts) {
    opts = opts || {};
    let w = 0, l = 0, pf = 0, pa = 0;
    for (const g of results) {
      if (g.homeId !== teamId && g.awayId !== teamId) continue;
      if (opts.regularOnly && (g.round || g.bowl)) continue;
      if (opts.postseasonOnly && !(g.round || g.bowl)) continue;
      const mine = g.homeId === teamId ? g.homeScore : g.awayScore;
      const theirs = g.homeId === teamId ? g.awayScore : g.homeScore;
      pf += mine;
      pa += theirs;
      if (mine > theirs) w++;
      else l++;
    }
    return { w, l, pf, pa, margin: pf - pa };
  }

  function conferenceRecord(results, teamId, teams) {
    const conf = teams[teamId] && teams[teamId].conferenceId;
    let w = 0, l = 0;
    for (const g of results) {
      if (g.homeId !== teamId && g.awayId !== teamId) continue;
      if (g.round || g.bowl) continue; // conf record = regular season
      const oppId = g.homeId === teamId ? g.awayId : g.homeId;
      const opp = teams[oppId];
      if (!opp || opp.conferenceId !== conf || conf === "fcs") continue;
      const mine = g.homeId === teamId ? g.homeScore : g.awayScore;
      const theirs = g.homeId === teamId ? g.awayScore : g.homeScore;
      if (mine > theirs) w++;
      else l++;
    }
    return { w, l };
  }

  function isPowerOrND(t) {
    if (!t) return false;
    if (String(t.id) === NOTRE_DAME) return true;
    return POWER4.has(String(t.conferenceId));
  }

  function confPrestige(t) {
    if (!t) return 0.4;
    if (String(t.id) === NOTRE_DAME) return 1.0;
    if (POWER4.has(String(t.conferenceId))) return 1.0;
    if (G6.has(String(t.conferenceId))) return 0.55;
    return 0.45;
  }

  /**
   * Sim Top 25 — committee-ish: résumé over brand.
   * Brand (AP seed) is only a tiebreaker-sized nudge.
   */
  function computeTop25(fbsIds, teams, results, schedules, currentWeek) {
    const playedOppRatings = {};
    const remaining = {};
    const regularish = results.filter((g) => !g.bowl || g.round === "conf-champ");

    const recCache = {};
    for (const id of fbsIds) recCache[id] = teamRecord(regularish, id);

    for (const id of fbsIds) {
      playedOppRatings[id] = [];
      remaining[id] = [];
      const sched = schedules[id] || [];
      for (const g of sched) {
        const opp = teams[g.opponentId];
        const rating = opp ? opp.overall : 50;
        if (g.week < currentWeek) {
          const played = regularish.some((r) => r.eventId === g.eventId);
          if (played) playedOppRatings[id].push(rating);
        } else if (g.week >= currentWeek) {
          remaining[id].push(rating);
        }
      }
    }

    const scored = fbsIds.map((id) => {
      const t = teams[id];
      const rec = recCache[id] || { w: 0, l: 0, pf: 0, pa: 0, margin: 0 };
      const games = rec.w + rec.l;
      const winPct = games ? rec.w / games : 0;
      const sosArr = playedOppRatings[id];
      const sos = sosArr.length ? sosArr.reduce((a, b) => a + b, 0) / sosArr.length / 100 : 0.55;
      const avgMargin = games ? rec.margin / games : 0;
      const rem = remaining[id];
      const remStr = rem.length ? rem.reduce((a, b) => a + b, 0) / rem.length / 100 : 0.55;
      const ap = t.apRank;
      const apSeed = ap ? (26 - ap) / 25 : 0.12;

      const marginScore = clamp((Math.tanh(avgMargin / 16) + 1) / 2, 0, 1);

      const conf = conferenceRecord(regularish, id, teams);
      const confGames = conf.w + conf.l;
      const confPct = confGames ? conf.w / confGames : winPct;
      const prestige = confPrestige(t);
      const confBlend = confGames >= 3 ? confPct : (confGames ? (confPct * confGames + winPct * (3 - confGames)) / 3 : winPct);
      const confStrength = confBlend * prestige;

      let qwRaw = 0;
      let qwCount = 0;
      let badLossPenalty = 0;
      let bestWinOvr = 0;
      for (const g of regularish) {
        if (g.homeId !== id && g.awayId !== id) continue;
        const won = winnerId(g) === id;
        const oppId = g.homeId === id ? g.awayId : g.homeId;
        const opp = teams[oppId];
        if (!opp) continue;
        const oppRec = recCache[oppId] || teamRecord(regularish, oppId);
        const oppGames = oppRec.w + oppRec.l;
        const oppPct = oppGames ? oppRec.w / oppGames : 0.5;
        const oppOvr = (opp.overall || 50) / 100;

        if (won) {
          let q = oppOvr * 0.9;
          if (isPowerOrND(opp)) q += 0.24;
          if ((opp.overall || 0) >= 88) q += 0.30;
          else if ((opp.overall || 0) >= 80) q += 0.17;
          else if ((opp.overall || 0) >= 72) q += 0.06;
          q += oppPct * 0.40;
          if ((opp.overall || 0) >= 88 && isPowerOrND(opp)) q += 0.20;
          qwRaw += q;
          qwCount++;
          bestWinOvr = Math.max(bestWinOvr, opp.overall || 0);
        } else {
          if (!isPowerOrND(opp) && (opp.overall || 50) < 68) badLossPenalty += 0.14;
          else if (!isPowerOrND(opp) && oppPct < 0.4) badLossPenalty += 0.07;
        }
      }
      const qwAvg = qwCount ? qwRaw / qwCount : 0;
      const qwVolume = 1 - Math.exp(-qwRaw / 2.6);
      const qualityWins = clamp(qwAvg * 0.42 + qwVolume * 0.58, 0, 1.2);

      const p4Hot = prestige >= 1.0 && games >= 9 && winPct >= 0.9 ? 4.0 : 0;
      const p4Perfect = prestige >= 1.0 && games >= 9 && winPct >= 0.99 ? 3.0 : 0;
      // Reward elite wins even without a gaudy record (committee "eye test", lightly)
      const eyeTest = bestWinOvr >= 88 ? 1.4 : bestWinOvr >= 82 ? 0.7 : 0;

      // Résumé first: record dominates, quality wins are conditioned on winning,
      // SOS is a nudge, and extra losses are taxed so 7–5 cannot outrank 9–3.
      const resume = (winPct * 0.62 + qualityWins * 0.26 + sos * 0.12) * (0.80 + 0.20 * prestige);
      const lossTax = Math.max(0, rec.l - 2) * 3.2;

      const score =
        resume * 100 +
        confStrength * 4 +
        marginScore * 3 +
        remStr * 2 +
        apSeed * 2 +
        p4Hot +
        p4Perfect +
        eyeTest -
        badLossPenalty * 8 -
        lossTax;

      return { id, score, rec, winPct, sos: sos * 100, avgMargin, confStrength, qualityWins, prestige };
    });

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.rec.w !== a.rec.w) return b.rec.w - a.rec.w;
      if ((b.qualityWins || 0) !== (a.qualityWins || 0)) return (b.qualityWins || 0) - (a.qualityWins || 0);
      return b.rec.margin - a.rec.margin;
    });
    return scored.map((row, i) => ({ rank: i + 1, ...row }));
  }

  function conferenceStandings(confId, fbsIds, teams, results) {
    return fbsIds
      .map((id) => teams[id])
      .filter((t) => t && t.conferenceId === confId)
      .map((t) => {
        const conf = conferenceRecord(results, t.id, teams);
        const rec = teamRecord(results.filter((g) => !g.bowl), t.id);
        return { team: t, conf, rec };
      })
      .sort((a, b) => {
        const aw = a.conf.w + a.conf.l ? a.conf.w / (a.conf.w + a.conf.l) : 0;
        const bw = b.conf.w + b.conf.l ? b.conf.w / (b.conf.w + b.conf.l) : 0;
        if (bw !== aw) return bw - aw;
        if (b.conf.w !== a.conf.w) return b.conf.w - a.conf.w;
        if (b.rec.w !== a.rec.w) return b.rec.w - a.rec.w;
        return b.rec.margin - a.rec.margin;
      });
  }

  /* ------------------------------------------------------------------ */
  /* Season stats                                                        */
  /* ------------------------------------------------------------------ */

  function accumulateSeasonStats(results, teamIds) {
    const byTeam = {};
    const ensure = (tid) => {
      if (!byTeam[tid]) byTeam[tid] = { passing: {}, rushing: {}, receiving: {} };
      return byTeam[tid];
    };
    const addPass = (bucket, p) => {
      if (!p || !p.name) return;
      const row = bucket[p.name] || { name: p.name, class: "", gp: 0, comp: 0, att: 0, yds: 0, td: 0, int: 0 };
      row.gp += 1;
      if (!row.class && p.class) row.class = normalizeClass(p.class);
      row.comp += p.comp || 0;
      row.att += p.att || 0;
      row.yds += p.yds || 0;
      row.td += p.td || 0;
      row.int += p.int || 0;
      bucket[p.name] = row;
    };
    const addRush = (bucket, p) => {
      if (!p || !p.name) return;
      const row = bucket[p.name] || { name: p.name, class: "", gp: 0, att: 0, yds: 0, td: 0 };
      row.gp += 1;
      if (!row.class && p.class) row.class = normalizeClass(p.class);
      row.att += p.att || 0;
      row.yds += p.yds || 0;
      row.td += p.td || 0;
      bucket[p.name] = row;
    };
    const addRec = (bucket, p) => {
      if (!p || !p.name) return;
      const row = bucket[p.name] || { name: p.name, class: "", gp: 0, rec: 0, yds: 0, td: 0 };
      row.gp += 1;
      if (!row.class && p.class) row.class = normalizeClass(p.class);
      row.rec += p.rec || 0;
      row.yds += p.yds || 0;
      row.td += p.td || 0;
      bucket[p.name] = row;
    };
    for (const g of results) {
      const sides = [
        { tid: g.homeId, leaders: g.homeLeaders },
        { tid: g.awayId, leaders: g.awayLeaders },
      ];
      for (const side of sides) {
        if (!side.leaders) continue;
        if (teamIds && teamIds.length && !teamIds.includes(side.tid)) continue;
        const b = ensure(side.tid);
        addPass(b.passing, side.leaders.passing);
        (side.leaders.rushing || []).forEach((p) => addRush(b.rushing, p));
        (side.leaders.receiving || []).forEach((p) => addRec(b.receiving, p));
      }
    }

    function withRates(row) {
      const gp = row.gp || 0;
      return {
        ...row,
        gp,
        ypg: gp ? row.yds / gp : 0,
        tdpg: gp ? row.td / gp : 0,
        tpg: gp ? (row.tackles || 0) / gp : 0,
      };
    }

    function toSorted(map, key) {
      return Object.values(map)
        .map(withRates)
        .sort((a, b) => (b[key] || 0) - (a[key] || 0) || (b.td || 0) - (a.td || 0) || (b.yds || 0) - (a.yds || 0));
    }

    function maxGp(rows) {
      return rows.reduce((m, r) => Math.max(m, r.gp || 0), 0);
    }

    function minGamesFor(rows) {
      const peak = maxGp(rows);
      if (peak >= 6) return 4;
      if (peak >= 3) return 3;
      return Math.max(1, peak);
    }

    function qualify(rows, kind) {
      const minG = minGamesFor(rows);
      return rows.filter((p) => {
        if ((p.gp || 0) < minG) return false;
        if (kind === "pass") return (p.att || 0) >= minG * 10;
        if (kind === "rush") return (p.att || 0) >= minG * 5;
        if (kind === "rec") return (p.rec || 0) >= minG * 2;
        if (kind === "def") return (p.tackles || 0) >= minG * 2;
        return true;
      });
    }

    function leadersByTotals(map, kind) {
      const all = toSorted(map, kind === "def" ? "tackles" : "yds");
      return qualify(all, kind).sort(
        (a, b) => ((b[kind === "def" ? "tackles" : "yds"] || 0) - (a[kind === "def" ? "tackles" : "yds"] || 0)) ||
          (b.td || 0) - (a.td || 0) || (b.gp || 0) - (a.gp || 0)
      );
    }

    const fbsLeaders = { passing: {}, rushing: {}, receiving: {} };
    for (const tid of Object.keys(byTeam)) {
      const b = byTeam[tid];
      Object.values(b.passing).forEach((p) => { fbsLeaders.passing[p.name + "|" + tid] = { ...p, teamId: tid }; });
      Object.values(b.rushing).forEach((p) => { fbsLeaders.rushing[p.name + "|" + tid] = { ...p, teamId: tid }; });
      Object.values(b.receiving).forEach((p) => { fbsLeaders.receiving[p.name + "|" + tid] = { ...p, teamId: tid }; });
    }

    const passPool = Object.values(fbsLeaders.passing).map(withRates);
    const rushPool = Object.values(fbsLeaders.rushing).map(withRates);
    const recPool = Object.values(fbsLeaders.receiving).map(withRates);

    return {
      byTeam,
      qualifiers: {
        passing: { minGames: minGamesFor(passPool), minAttPerGame: 10 },
        rushing: { minGames: minGamesFor(rushPool), minAttPerGame: 5 },
        receiving: { minGames: minGamesFor(recPool), minRecPerGame: 2 },
      },
      leaders: {
        passing: leadersByTotals(fbsLeaders.passing, "pass"),
        rushing: leadersByTotals(fbsLeaders.rushing, "rush"),
        receiving: leadersByTotals(fbsLeaders.receiving, "rec"),
      },
      teamLeaders(teamId) {
        const b = byTeam[teamId] || { passing: {}, rushing: {}, receiving: {} };
        return {
          passing: toSorted(b.passing, "yds").filter((p) => (p.att || 0) > 0),
          rushing: toSorted(b.rushing, "yds").filter((p) => (p.att || 0) > 0),
          receiving: toSorted(b.receiving, "yds").filter((p) => (p.rec || 0) > 0),
        };
      },
    };
  }

  /** Team-level season totals (points, yards, allowed) for the stats screen. */
  function teamSeasonTotals(results, teamId) {
    const out = {
      gp: 0, pf: 0, pa: 0, passYds: 0, rushYds: 0, totalYds: 0,
      passYdsAllowed: 0, rushYdsAllowed: 0, totalYdsAllowed: 0,
      passAtt: 0, completions: 0, rushAtt: 0, turnovers: 0, takeaways: 0,
      sacks: 0, thirdDownConv: 0, thirdDownAtt: 0,
    };
    for (const g of results) {
      if (g.homeId !== teamId && g.awayId !== teamId) continue;
      const mine = g.homeId === teamId ? g.homeStats : g.awayStats;
      const theirs = g.homeId === teamId ? g.awayStats : g.homeStats;
      if (!mine || !theirs) continue;
      out.gp += 1;
      out.pf += g.homeId === teamId ? g.homeScore : g.awayScore;
      out.pa += g.homeId === teamId ? g.awayScore : g.homeScore;
      out.passYds += mine.passYds || 0;
      out.rushYds += mine.rushYds || 0;
      out.totalYds += mine.totalYds || 0;
      out.passYdsAllowed += theirs.passYds || 0;
      out.rushYdsAllowed += theirs.rushYds || 0;
      out.totalYdsAllowed += theirs.totalYds || 0;
      out.passAtt += mine.passAtt || 0;
      out.completions += mine.completions || 0;
      out.rushAtt += mine.rushAtt || 0;
      out.turnovers += mine.turnovers || 0;
      out.takeaways += theirs.turnovers || 0;
      out.sacks += mine.sacks || 0;
      out.thirdDownConv += mine.thirdDownConv || 0;
      out.thirdDownAtt += mine.thirdDownAtt || 0;
    }
    const gp = out.gp || 1;
    out.ppg = out.pf / gp;
    out.papg = out.pa / gp;
    out.ypg = out.totalYds / gp;
    out.ypaAllowed = out.totalYdsAllowed / gp;
    out.passYpg = out.passYds / gp;
    out.rushYpg = out.rushYds / gp;
    out.compPct = out.passAtt ? out.completions / out.passAtt : 0;
    out.thirdPct = out.thirdDownAtt ? out.thirdDownConv / out.thirdDownAtt : 0;
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* Postseason                                                          */
  /* ------------------------------------------------------------------ */

  function buildConferenceChampionships(fbsIds, teams, results, conferences) {
    const games = [];
    for (const conf of conferences) {
      if (conf.id === INDEPENDENT) continue;
      const standings = conferenceStandings(conf.id, fbsIds, teams, results);
      if (standings.length < 4) continue;
      const a = standings[0].team;
      const b = standings[1].team;
      games.push({
        eventId: "cc-" + conf.id,
        round: "conf-champ",
        label: conf.name + " Championship",
        bowl: null,
        homeId: a.id,
        awayId: b.id,
        neutralSite: true,
        week: "CC",
      });
    }
    return games;
  }

  /**
   * 2026–27 CFP selection:
   *  - Auto bids: ACC / Big Ten / Big 12 / SEC champions + best-ranked G6 team
   *  - At-large: next highest-ranked teams to fill 12
   *  - Seeds 1–4: the four highest-ranked CONFERENCE CHAMPIONS (real rule)
   *  - First round: 5v12, 6v11, 7v10, 8v9 (higher seed hosts)
   */
  function selectCfpField(ranked, teams, conferenceChamps) {
    const byId = {};
    ranked.forEach((r) => { byId[r.id] = r; });
    const rankOf = (id) => (byId[id] ? byId[id].rank : 99);

    const champIds = [];
    for (const confId of ["1", "5", "4", "8"]) {
      const id = conferenceChamps[confId];
      if (id && !champIds.includes(id)) champIds.push(id);
    }
    const g6Best = ranked.find((r) => teams[r.id] && G6.has(String(teams[r.id].conferenceId)));
    if (g6Best && !champIds.includes(g6Best.id)) champIds.push(g6Best.id);

    champIds.sort((a, b) => rankOf(a) - rankOf(b));
    const used = new Set();
    const field = [];

    // Top four conference champions get the byes (1–4)
    for (const id of champIds.slice(0, 4)) {
      if (used.has(id)) continue;
      used.add(id);
      field.push({ teamId: id, autoBid: true, reason: "Conference champion", rank: rankOf(id) });
    }

    // Remaining champs (5th, if any) plus at-large by poll, seeds 5–12
    const pool = [];
    champIds.slice(4).forEach((id) => {
      if (!used.has(id)) pool.push({ teamId: id, autoBid: true, reason: "Conference champion", rank: rankOf(id) });
    });
    for (const r of ranked) {
      if (field.length + pool.length >= 12) break;
      if (used.has(r.id)) continue;
      if (pool.some((p) => p.teamId === r.id)) continue;
      pool.push({ teamId: r.id, autoBid: false, reason: "At-large", rank: r.rank });
    }
    pool.sort((a, b) => a.rank - b.rank);
    for (const p of pool) {
      if (field.length >= 12) break;
      if (used.has(p.teamId)) continue;
      used.add(p.teamId);
      field.push(p);
    }

    field.forEach((f, i) => { f.seed = i + 1; });
    return field;
  }

  function winnerId(box) {
    if (!box) return null;
    if (box.homeScore > box.awayScore) return box.homeId;
    if (box.awayScore > box.homeScore) return box.awayId;
    return null;
  }

  /**
   * Bowl pool with approximate real tie-ins. Order = selection order.
   * `ties` are conference ids; a bowl will try those first, then fall back
   * to any available team from a different conference.
   */
  const BOWL_POOL = [
    { id: "citrus", name: "Citrus Bowl", ties: ["5", "8"] },
    { id: "reliaquest", name: "ReliaQuest Bowl", ties: ["8", "5"] },
    { id: "alamo", name: "Alamo Bowl", ties: ["4", "9"] },
    { id: "holiday", name: "Holiday Bowl", ties: ["1", "9"] },
    { id: "texas", name: "Texas Bowl", ties: ["8", "4"] },
    { id: "gator", name: "Gator Bowl", ties: ["8", "1"] },
    { id: "music-city", name: "Music City Bowl", ties: ["8", "5"] },
    { id: "las-vegas", name: "Las Vegas Bowl", ties: ["5", "9"] },
    { id: "sun", name: "Sun Bowl", ties: ["1", "9"] },
    { id: "liberty", name: "Liberty Bowl", ties: ["8", "4"] },
    { id: "dukes-mayo", name: "Duke's Mayo Bowl", ties: ["1", "5"] },
    { id: "fenway", name: "Fenway Bowl", ties: ["1", "151"] },
    { id: "independence", name: "Independence Bowl", ties: ["4", "8"] },
    { id: "military", name: "Military Bowl", ties: ["1", "151"] },
    { id: "pinstripe", name: "Pinstripe Bowl", ties: ["5", "1"] },
    { id: "pop-tarts", name: "Pop-Tarts Bowl", ties: ["4", "1"] },
    { id: "armed-forces", name: "Armed Forces Bowl", ties: ["4", "17"] },
    { id: "birmingham", name: "Birmingham Bowl", ties: ["8", "151"] },
    { id: "hawaii", name: "Hawaiʻi Bowl", ties: ["17", "151"] },
    { id: "new-mexico", name: "New Mexico Bowl", ties: ["17", "12"] },
    { id: "myrtle-beach", name: "Myrtle Beach Bowl", ties: ["37", "15"] },
    { id: "boca-raton", name: "Boca Raton Bowl", ties: ["151", "12"] },
    { id: "cure", name: "Cure Bowl", ties: ["37", "15"] },
    { id: "68-ventures", name: "68 Ventures Bowl", ties: ["37", "15"] },
    { id: "gasparilla", name: "Gasparilla Bowl", ties: ["8", "1"] },
    { id: "first-responder", name: "First Responder Bowl", ties: ["12", "17"] },
    { id: "frisco", name: "Frisco Bowl", ties: ["151", "37"] },
    { id: "camellia", name: "Camellia Bowl", ties: ["37", "15"] },
    { id: "arizona", name: "Arizona Bowl", ties: ["17", "15"] },
    { id: "potato", name: "Famous Idaho Potato Bowl", ties: ["15", "17"] },
    { id: "bahamas", name: "Bahamas Bowl", ties: ["12", "15"] },
    { id: "detroit", name: "Quick Lane Bowl", ties: ["15", "5"] },
    { id: "gameabove", name: "GameAbove Sports Bowl", ties: ["15", "151"] },
    { id: "salute", name: "Salute to Veterans Bowl", ties: ["37", "12"] },
    { id: "new-orleans", name: "New Orleans Bowl", ties: ["37", "12"] },
    { id: "liberty-2", name: "Liberty Stadium Bowl", ties: ["12", "37"] },
    { id: "orange-blossom", name: "Orange Blossom Bowl", ties: ["151", "37"] },
    { id: "all-american", name: "All-American Bowl", ties: ["1", "151"] },
    { id: "springs", name: "Colorado Springs Bowl", ties: ["17", "12"] },
    { id: "gateway", name: "Gateway Bowl", ties: ["4", "17"] },
    { id: "at-large-1", name: "Independence Hall Classic", ties: [] },
    { id: "at-large-2", name: "Bluebonnet Classic", ties: [] },
  ];

  function buildBowls(eligibleRanked, teams, results, pool) {
    const bowls = [];
    const used = new Set();
    const playedPairs = new Set();
    for (const g of results) {
      if (g.round || g.bowl) continue;
      const a = String(g.homeId);
      const b = String(g.awayId);
      playedPairs.add(a < b ? a + "|" + b : b + "|" + a);
    }
    const byId = {};
    eligibleRanked.forEach((r) => { byId[r.id] = r; });

    const confOf = (id) => String((teams[id] || {}).conferenceId || "");
    const available = () => eligibleRanked.filter((r) => !used.has(r.id));
    const rematch = (a, b) => {
      const x = String(a);
      const y = String(b);
      return playedPairs.has(x < y ? x + "|" + y : y + "|" + x);
    };

    function pick(confId, opponentId) {
      const list = available();
      const oppConf = opponentId ? confOf(opponentId) : null;
      const ok = (r) =>
        !rematch(r.id, opponentId) &&
        confOf(r.id) !== oppConf &&
        (!confId || confOf(r.id) === String(confId));
      const poolList = list.filter(ok);
      if (poolList.length) return poolList[0]; // ranked by poll order
      return null;
    }

    for (const def of pool) {
      if (used.size >= eligibleRanked.length) break;
      let home = null;
      let away = null;
      const ties = def.ties || [];
      if (ties.length >= 2) {
        home = pick(ties[0], null);
        if (home) away = pick(ties[1], home.id);
        if (!away) {
          home = null;
          away = null;
        }
      }
      if (!home || !away) {
        // At-large fallback: best available vs next best from another conference
        const list = available();
        for (let i = 0; i < list.length && !home; i++) {
          for (let j = i + 1; j < list.length; j++) {
            if (confOf(list[i].id) === confOf(list[j].id)) continue;
            if (rematch(list[i].id, list[j].id)) continue;
            home = list[i];
            away = list[j];
            break;
          }
        }
      }
      if (!home || !away) {
        home = null;
        away = null;
        continue;
      }
      if (!home || !away) continue;
      used.add(home.id);
      used.add(away.id);
      bowls.push({
        eventId: "bowl-" + def.id,
        round: "bowl",
        label: def.name,
        bowl: def.name,
        homeId: home.id,
        awayId: away.id,
        neutralSite: true,
        week: "BOWL",
      });
    }
    return { bowls, leftOut: eligibleRanked.filter((r) => !used.has(r.id)).map((r) => r.id) };
  }

  function buildPostseason(ranked, teams, conferenceChamps, postseasonMeta, results) {
    const field = selectCfpField(ranked, teams, conferenceChamps);
    const seedMap = {};
    field.forEach((f) => { seedMap[f.seed] = f.teamId; });

    const firstRound = [
      { eventId: "cfp-r1-5-12", seedHome: 5, seedAway: 12 },
      { eventId: "cfp-r1-6-11", seedHome: 6, seedAway: 11 },
      { eventId: "cfp-r1-7-10", seedHome: 7, seedAway: 10 },
      { eventId: "cfp-r1-8-9", seedHome: 8, seedAway: 9 },
    ].map((g) => ({
      eventId: g.eventId,
      round: "cfp-first",
      label: "CFP First Round",
      bowl: null,
      homeId: seedMap[g.seedHome],
      awayId: seedMap[g.seedAway],
      seedHome: g.seedHome,
      seedAway: g.seedAway,
      neutralSite: false,
      week: "PS1",
    }));

    const cfpBowls = (postseasonMeta && postseasonMeta.cfpBowls) || [];
    const quarterSlots = [
      { eventId: "cfp-qf-1", byeSeed: 1, fromGame: "cfp-r1-8-9", bowl: cfpBowls[0] },
      { eventId: "cfp-qf-2", byeSeed: 4, fromGame: "cfp-r1-5-12", bowl: cfpBowls[1] },
      { eventId: "cfp-qf-3", byeSeed: 2, fromGame: "cfp-r1-7-10", bowl: cfpBowls[2] },
      { eventId: "cfp-qf-4", byeSeed: 3, fromGame: "cfp-r1-6-11", bowl: cfpBowls[3] },
    ];

    const cfpIds = new Set(field.map((f) => f.teamId));
    const eligible = ranked.filter((r) => {
      if (cfpIds.has(r.id)) return false;
      const rec = teamRecord(results.filter((g) => !g.bowl || g.round === "conf-champ"), r.id);
      return rec.w >= 6;
    });
    const bowlResult = buildBowls(eligible, teams, results, BOWL_POOL);

    return {
      field,
      firstRound,
      quarterSlots,
      bowls: bowlResult.bowls,
      bowlsLeftOut: bowlResult.leftOut,
      cfpBowlNames: cfpBowls.map((b) => b.name),
      semiBowlNames: [cfpBowls[4] ? cfpBowls[4].name : "Rose Bowl", cfpBowls[5] ? cfpBowls[5].name : "Sugar Bowl"],
      championshipName: (postseasonMeta && postseasonMeta.championship && postseasonMeta.championship.name) || "CFP National Championship",
    };
  }

  function buildQuarterfinals(pkg, resultsById, seedMap) {
    return pkg.quarterSlots.map((slot) => {
      const fr = resultsById[slot.fromGame];
      const opp = fr ? winnerId(fr) : null;
      const bye = seedMap[slot.byeSeed];
      return {
        eventId: slot.eventId,
        round: "cfp-quarters",
        label: slot.bowl ? slot.bowl.name : "CFP Quarterfinal",
        bowl: slot.bowl ? slot.bowl.name : null,
        homeId: bye,
        awayId: opp,
        neutralSite: true,
        week: "PS2",
        byeSeed: slot.byeSeed,
      };
    });
  }

  function buildSemifinals(qfResults, pkg) {
    const order = ["cfp-qf-1", "cfp-qf-2", "cfp-qf-3", "cfp-qf-4"];
    const winners = order.map((id) => {
      const box = qfResults[id];
      return box ? winnerId(box) : null;
    });
    return [
      {
        eventId: "cfp-sf-1",
        round: "cfp-semis",
        label: pkg.semiBowlNames[0] || "CFP Semifinal",
        bowl: pkg.semiBowlNames[0] || "Rose Bowl",
        homeId: winners[0],
        awayId: winners[1],
        neutralSite: true,
        week: "PS3",
      },
      {
        eventId: "cfp-sf-2",
        round: "cfp-semis",
        label: pkg.semiBowlNames[1] || "CFP Semifinal",
        bowl: pkg.semiBowlNames[1] || "Sugar Bowl",
        homeId: winners[2],
        awayId: winners[3],
        neutralSite: true,
        week: "PS3",
      },
    ];
  }

  function buildChampionship(sfResults, pkg) {
    const w1 = sfResults["cfp-sf-1"] ? winnerId(sfResults["cfp-sf-1"]) : null;
    const w2 = sfResults["cfp-sf-2"] ? winnerId(sfResults["cfp-sf-2"]) : null;
    return {
      eventId: "cfp-championship",
      round: "cfp-championship",
      label: pkg.championshipName,
      bowl: pkg.championshipName,
      homeId: w1,
      awayId: w2,
      neutralSite: true,
      week: "PS4",
    };
  }

  function seasonRecap(teamId, teams, results, ranked, postseason) {
    const t = teams[teamId];
    const allRec = teamRecord(results, teamId);
    const conf = conferenceRecord(results, teamId, teams);
    const pollRow = ranked.find((r) => r.id === teamId);
    const finalRank = pollRow && pollRow.rank <= 25 ? pollRow.rank : null;

    let bowlResult = "Did not bowl";
    const myPost = results.filter(
      (g) => (g.homeId === teamId || g.awayId === teamId) && (g.bowl || (g.round && g.round !== "conf-champ"))
    );
    const confChampGame = results.find(
      (g) => g.round === "conf-champ" && (g.homeId === teamId || g.awayId === teamId)
    );
    let confChampNote = null;
    if (confChampGame) {
      confChampNote = winnerId(confChampGame) === teamId ? "Won conference championship" : "Lost conference championship";
    }

    if (myPost.length) {
      const last = myPost[myPost.length - 1];
      const won = winnerId(last) === teamId;
      const name = last.bowl || last.label || "bowl";
      if (last.round === "cfp-championship") {
        bowlResult = won ? "Won CFP National Championship" : "Lost CFP National Championship";
      } else if (last.round && String(last.round).startsWith("cfp")) {
        bowlResult = (won ? "Won " : "Lost ") + name;
      } else {
        bowlResult = (won ? "Won " : "Lost ") + name;
      }
    }

    let bestWin = null;
    for (const g of results) {
      if (g.homeId !== teamId && g.awayId !== teamId) continue;
      if (winnerId(g) !== teamId) continue;
      const oppId = g.homeId === teamId ? g.awayId : g.homeId;
      const oppRank = ranked.find((r) => r.id === oppId);
      if (!oppRank) continue;
      if (!bestWin || oppRank.rank < bestWin.rank) {
        bestWin = {
          rank: oppRank.rank,
          name: teams[oppId].shortName || teams[oppId].name,
          score: (g.homeId === teamId ? g.homeScore : g.awayScore) + "-" + (g.homeId === teamId ? g.awayScore : g.homeScore),
        };
      }
    }

    const summaryParts = [];
    if (bestWin && bestWin.rank <= 25) {
      summaryParts.push("Best win: #" + bestWin.rank + " " + bestWin.name + " (" + bestWin.score + ")");
    }
    if (confChampNote) summaryParts.push(confChampNote);

    return {
      teamId,
      name: t.shortName || t.name,
      fullName: t.name,
      record: allRec,
      confRecord: conf,
      conference: t.conference,
      finalRank,
      bowlResult,
      confChampNote,
      bestWin,
      summary: summaryParts.join(" · ") || null,
    };
  }

  /* ------------------------------------------------------------------ */
  /* Multi-year schedule generation (season 2+)                          */
  /* ------------------------------------------------------------------ */

  /** Target conference games per team. ACC has 17 teams, so 8 is the max even split. */
  const CONF_GAME_TARGETS = {
    "151": 8, // American
    "1": 8,   // ACC (17 teams → 8 each)
    "4": 9,   // Big 12
    "5": 9,   // Big Ten
    "12": 8,  // CUSA
    "18": 0,  // Independents
    "15": 8,  // MAC
    "17": 8,  // Mountain West
    "9": 7,   // Pac-12
    "8": 9,   // SEC
    "37": 8,  // Sun Belt
  };

  const TOTAL_GAMES_TARGET = 12;

  const RIVALRY_DEFS = [
    { a: "Michigan", b: "Ohio State" },
    { a: "Alabama", b: "Auburn" },
    { a: "Iowa", b: "Iowa State" },
    { a: "Texas", b: "Oklahoma", neutral: true },
    { a: "USC", b: "UCLA" },
    { a: "Georgia", b: "Florida", neutral: true },
    { a: "Michigan", b: "Michigan State" },
    { a: "Ohio State", b: "Michigan State" },
    { a: "Penn State", b: "Ohio State" },
    { a: "Penn State", b: "Michigan State" },
    { a: "Clemson", b: "South Carolina" },
    { a: "Florida", b: "Florida State" },
    { a: "Georgia", b: "Georgia Tech" },
    { a: "Notre Dame", b: "USC" },
    { a: "Notre Dame", b: "Navy" },
    { a: "Notre Dame", b: "Stanford" },
    { a: "Texas", b: "Texas A&M" },
    { a: "Oklahoma", b: "Oklahoma State" },
    { a: "Ole Miss", b: "Mississippi State" },
    { a: "LSU", b: "Alabama" },
    { a: "LSU", b: "Florida" },
    { a: "Tennessee", b: "Alabama" },
    { a: "Auburn", b: "Georgia" },
    { a: "Kentucky", b: "Louisville" },
    { a: "Oregon", b: "Oregon State" },
    { a: "Washington", b: "Washington State" },
    { a: "Wisconsin", b: "Minnesota" },
    { a: "Nebraska", b: "Iowa" },
    { a: "Indiana", b: "Purdue" },
    { a: "Illinois", b: "Northwestern" },
    { a: "BYU", b: "Utah" },
    { a: "Utah", b: "Colorado" },
    { a: "Arizona", b: "Arizona St" },
    { a: "Kansas", b: "Kansas State" },
    { a: "Missouri", b: "Kansas" },
    { a: "Baylor", b: "TCU" },
    { a: "Texas Tech", b: "Texas" },
    { a: "Virginia", b: "Virginia Tech" },
    { a: "North Carolina", b: "NC State" },
    { a: "North Carolina", b: "Duke" },
    { a: "Stanford", b: "California" },
    { a: "Pitt", b: "West Virginia" },
    { a: "Miami", b: "Florida State" },
    { a: "Boise St", b: "Fresno St" },
    { a: "Army", b: "Navy", neutral: true },
    { a: "Army", b: "Air Force" },
    { a: "Navy", b: "Air Force" },
    { a: "Cincinnati", b: "Louisville" },
    { a: "Memphis", b: "UCF" },
    { a: "SMU", b: "Houston" },
    { a: "Colorado", b: "Nebraska" },
    { a: "Florida State", b: "Clemson" },
    { a: "Oregon", b: "Washington" },
    { a: "Michigan", b: "Penn State" },
    { a: "Ohio State", b: "Wisconsin" },
    { a: "Alabama", b: "Georgia" },
    { a: "Texas A&M", b: "LSU" },
    { a: "South Carolina", b: "Georgia" },
    { a: "Wake Forest", b: "Duke" },
    { a: "Boston College", b: "Syracuse" },
    { a: "Rutgers", b: "Maryland" },
    { a: "UConn", b: "UCF" },
    { a: "Troy", b: "South Alabama" },
    { a: "Appalachian St", b: "Georgia Southern" },
    { a: "Louisiana", b: "Louisiana Monroe" },
    { a: "Miami (OH)", b: "Ohio" },
    { a: "Toledo", b: "Bowling Green" },
    { a: "Western Michigan", b: "Central Michigan" },
    { a: "Colorado St", b: "Wyoming" },
    { a: "San Diego St", b: "Fresno St" },
    { a: "San Jose St", b: "Fresno St" },
    { a: "Utah State", b: "BYU" },
    { a: "New Mexico", b: "New Mexico St" },
    { a: "UTEP", b: "New Mexico St" },
    { a: "Middle Tennessee", b: "Western Kentucky" },
    { a: "Rice", b: "Houston" },
    { a: "Tulsa", b: "SMU" },
    { a: "East Carolina", b: "NC State" },
    { a: "South Florida", b: "UCF" },
    { a: "Temple", b: "Navy" },
    { a: "Akron", b: "Kent State" },
    { a: "Buffalo", b: "UMass" },
    { a: "Old Dominion", b: "James Madison" },
    { a: "Marshall", b: "West Virginia" },
    { a: "Liberty", b: "James Madison" },
    { a: "Jacksonville St", b: "Troy" },
    { a: "Sam Houston", b: "Texas State" },
    { a: "Kennesaw St", b: "Georgia State" },
    { a: "Delaware", b: "Temple" },
    { a: "Missouri State", b: "Arkansas State" },
  ];

  const NAME_ALIASES = {
    "florida state": ["Florida State", "Florida St"],
    "michigan state": ["Michigan State", "Michigan St"],
    "oklahoma state": ["Oklahoma State", "Oklahoma St"],
    "mississippi state": ["Mississippi State", "Mississippi St"],
    "oregon state": ["Oregon State", "Oregon St"],
    "washington state": ["Washington State", "Washington St"],
    "arizona state": ["Arizona State", "Arizona St"],
    "kansas state": ["Kansas State", "Kansas St"],
    "florida atlantic": ["Florida Atlantic", "FAU"],
    "cal": ["California", "Cal"],
    "miami (oh)": ["Miami (OH)", "Miami OH", "Miami (Ohio)"],
    "miami (fl)": ["Miami", "Miami (FL)"],
  };

  function buildNameIndex(teams, fbsIds) {
    const idx = {};
    for (const id of fbsIds) {
      const t = teams[id];
      if (!t) continue;
      const keys = [t.shortName, t.name, t.abbreviation, t.displayName]
        .filter(Boolean)
        .map((s) => String(s).toLowerCase());
      for (const k of keys) idx[k] = id;
    }
    return idx;
  }

  function resolveTeamId(nameIndex, name) {
    if (!name) return null;
    const key = String(name).toLowerCase();
    if (nameIndex[key]) return nameIndex[key];
    const aliases = NAME_ALIASES[key] || [name];
    for (const a of aliases) {
      const hit = nameIndex[String(a).toLowerCase()];
      if (hit) return hit;
    }
    for (const [k, id] of Object.entries(nameIndex)) {
      if (k === key || k.startsWith(key + " ") || key.startsWith(k + " ")) return id;
    }
    return null;
  }

  function pairKey(a, b) {
    return a < b ? a + "|" + b : b + "|" + a;
  }

  /**
   * Generate a full FBS regular-season slate for `year`.
   * - Correct conference-game targets per conference
   * - One FCS tune-up for most teams
   * - Conflict-free weeks (maximal matching per week, restarts if needed)
   * - 12 games per team, no duplicate opponents
   */
  function generateSeasonSchedule(opts) {
    const teams = opts.teams;
    const fbsIds = opts.fbsTeamIds.slice();
    const year = opts.year || 2027;
    const baseSeed = opts.seasonSeed != null ? opts.seasonSeed : hashSeed(String(year));
    const fbsSet = new Set(fbsIds);
    const nameIndex = buildNameIndex(teams, fbsIds);

    const fcsPoolAll = Object.keys(teams).filter((id) => !fbsSet.has(id));

    function attempt(run) {
      const rng = mulberry32((baseSeed + run * 7919) >>> 0);
      const confNeed = {};
      const totalNeed = {};
      const opponents = {};
      const homeCount = {};
      const awayCount = {};
      for (const id of fbsIds) {
        confNeed[id] = CONF_GAME_TARGETS[teams[id].conferenceId] != null ? CONF_GAME_TARGETS[teams[id].conferenceId] : 8;
        totalNeed[id] = TOTAL_GAMES_TARGET;
        opponents[id] = new Set();
        homeCount[id] = 0;
        awayCount[id] = 0;
      }

      const edges = [];
      const edgeSet = new Set();
      function canPair(a, b) {
        if (a === b) return false;
        if (opponents[a] && opponents[a].has(b)) return false;
        if (opponents[b] && opponents[b].has(a)) return false;
        return true;
      }
      function pickHome(a, b, neutral) {
        if (neutral) return { homeId: a, awayId: b, neutralSite: true };
        const aBias = homeCount[a] - awayCount[a];
        const bBias = homeCount[b] - awayCount[b];
        let aHome;
        if (aBias < bBias - 0.5) aHome = true;
        else if (bBias < aBias - 0.5) aHome = false;
        else aHome = (hashSeed(pairKey(a, b) + "|" + year + "|" + run) % 2) === 0;
        return aHome ? { homeId: a, awayId: b, neutralSite: false } : { homeId: b, awayId: a, neutralSite: false };
      }
      function addEdge(homeId, awayId, meta) {
        const key = pairKey(homeId, awayId);
        const homeFbs = Object.prototype.hasOwnProperty.call(totalNeed, homeId);
        const awayFbs = Object.prototype.hasOwnProperty.call(totalNeed, awayId);
        if (edgeSet.has(key)) return false;
        if (!canPair(homeId, awayId)) return false;
        if (meta.isConf) {
          if (!homeFbs || !awayFbs) return false;
          if (confNeed[homeId] <= 0 || confNeed[awayId] <= 0) return false;
          if (totalNeed[homeId] <= 0 || totalNeed[awayId] <= 0) return false;
          confNeed[homeId]--;
          confNeed[awayId]--;
        }
        if ((homeFbs && totalNeed[homeId] <= 0) || (awayFbs && totalNeed[awayId] <= 0)) return false;
        if (homeFbs) totalNeed[homeId]--;
        if (awayFbs) totalNeed[awayId]--;
        edgeSet.add(key);
        if (homeFbs) opponents[homeId].add(awayId);
        if (awayFbs) opponents[awayId].add(homeId);
        if (!meta.neutralSite) {
          if (homeFbs) homeCount[homeId]++;
          if (awayFbs) awayCount[awayId]++;
        }
        edges.push({
          homeId,
          awayId,
          neutralSite: !!meta.neutralSite,
          isConf: !!meta.isConf,
          isRivalry: !!meta.isRivalry,
        });
        return true;
      }

      // 1) Protected rivalries
      const crossConfRivalries = [];
      const seenPairs = new Set();
      for (const def of RIVALRY_DEFS) {
        const a = resolveTeamId(nameIndex, def.a);
        const b = resolveTeamId(nameIndex, def.b);
        if (!a || !b || a === b || !fbsSet.has(a) || !fbsSet.has(b)) continue;
        const key = pairKey(a, b);
        if (seenPairs.has(key)) continue;
        seenPairs.add(key);
        const sameConf = teams[a].conferenceId === teams[b].conferenceId && teams[a].conferenceId !== INDEPENDENT;
        if (!sameConf) {
          crossConfRivalries.push({ a, b, neutral: !!def.neutral });
          continue;
        }
        const ha = pickHome(a, b, !!def.neutral);
        addEdge(ha.homeId, ha.awayId, { isConf: true, isRivalry: true, neutralSite: ha.neutralSite || !!def.neutral });
      }

      // 2) Conference games — greedy by greatest remaining need
      const byConf = {};
      for (const id of fbsIds) {
        const c = teams[id].conferenceId;
        if (c === INDEPENDENT) continue;
        if (!byConf[c]) byConf[c] = [];
        byConf[c].push(id);
      }
      for (const confId of Object.keys(byConf)) {
        const members = byConf[confId];
        const target = CONF_GAME_TARGETS[confId] != null ? CONF_GAME_TARGETS[confId] : 8;
        const maxConf = Math.min(members.length - 1, target);
        // Balance odd totals: one team may play maxConf-1
        const have = {};
        for (const id of members) have[id] = maxConf - (confNeed[id] || 0);
        let guard = 0;
        while (guard++ < 4000) {
          const needy = members
            .filter((id) => (confNeed[id] || 0) > 0 && totalNeed[id] > 0)
            .sort((a, b) => (confNeed[b] || 0) - (confNeed[a] || 0) || rng() - 0.5);
          if (!needy.length) break;
          const a = needy[0];
          const partners = members
            .filter((b) => b !== a && (confNeed[b] || 0) > 0 && totalNeed[b] > 0 && !opponents[a].has(b))
            .sort((x, y) => (confNeed[y] || 0) - (confNeed[x] || 0) || rng() - 0.5);
          let placed = false;
          for (const b of partners.slice(0, 6)) {
            const ha = pickHome(a, b, false);
            if (addEdge(ha.homeId, ha.awayId, { isConf: true, isRivalry: false, neutralSite: false })) {
              placed = true;
              break;
            }
          }
          if (!placed) {
            // This team cannot be matched any further (odd count) — accept one short
            confNeed[a] = 0;
            totalNeed[a] = totalNeed[a];
          }
        }
        // Record any shortfall so the caller can report it
        for (const id of members) {
          if ((confNeed[id] || 0) > 0) {
            // leave the need in totalNeed; it will be filled with a non-conf game
            confNeed[id] = 0;
          }
        }
      }

      // 3) Cross-conference rivalries
      for (const r of crossConfRivalries) {
        if (totalNeed[r.a] <= 0 || totalNeed[r.b] <= 0) continue;
        const ha = pickHome(r.a, r.b, r.neutral);
        addEdge(ha.homeId, ha.awayId, { isConf: false, isRivalry: true, neutralSite: ha.neutralSite || r.neutral });
      }

      // 4) Non-conference fill: FBS first, then one FCS game where needed
      let guard = 0;
      while (guard++ < 6000) {
        const needers = fbsIds.filter((id) => totalNeed[id] > 0).sort((a, b) => totalNeed[b] - totalNeed[a]);
        if (!needers.length) break;
        let placed = false;
        for (const a of needers) {
          if (totalNeed[a] <= 0) continue;
          const cands = fbsIds.filter(
            (b) =>
              b !== a &&
              totalNeed[b] > 0 &&
              !opponents[a].has(b) &&
              (teams[a].conferenceId === INDEPENDENT ||
                teams[b].conferenceId === INDEPENDENT ||
                teams[a].conferenceId !== teams[b].conferenceId)
          );
          for (let i = cands.length - 1; i > 0; i--) {
            const j = Math.floor(rng() * (i + 1));
            const tmp = cands[i];
            cands[i] = cands[j];
            cands[j] = tmp;
          }
          cands.sort((x, y) => {
            const dx = Math.abs((teams[x].overall || 60) - (teams[a].overall || 60));
            const dy = Math.abs((teams[y].overall || 60) - (teams[a].overall || 60));
            return dx - dy;
          });
          for (const b of cands.slice(0, 24)) {
            const ha = pickHome(a, b, false);
            if (addEdge(ha.homeId, ha.awayId, { isConf: false, isRivalry: false, neutralSite: false })) {
              placed = true;
              break;
            }
          }
          if (placed) break;
        }
        if (placed) continue;

        // FCS tune-up for the most needy team
        const a = needers[0];
        const fcsCands = fcsPoolAll
          .filter((id) => !opponents[a].has(id) && teams[id] && teams[id].isFbs !== true)
          .slice(0, 30);
        for (let i = fcsCands.length - 1; i > 0; i--) {
          const j = Math.floor(rng() * (i + 1));
          const tmp = fcsCands[i];
          fcsCands[i] = fcsCands[j];
          fcsCands[j] = tmp;
        }
        let done = false;
        for (const fcsId of fcsCands) {
          if (addEdge(a, fcsId, { isConf: false, isRivalry: false, neutralSite: false })) {
            done = true;
            break;
          }
        }
        if (!done) break;
      }

      // 5) Weeks: maximal matching per week, non-conf early, conf late
      const weekSlots = {};
      for (const id of fbsIds) weekSlots[id] = new Set();
      const assigned = [];
      const unassigned = edges.slice();
      function prefScore(edge, week) {
        if (edge.isRivalry) {
          if (week >= 11) return 3;
          if (week <= 4) return 1.5;
          return 0;
        }
        if (edge.isConf) {
          if (week >= 6 && week <= 14) return 2.4 - Math.abs(10 - week) * 0.05;
          return -1;
        }
        if (week >= 1 && week <= 5) return 2.6 - week * 0.12;
        if (week >= 12 && week <= 14) return 0.6;
        return 0;
      }
      const order = unassigned.slice().sort((a, b) => (b.isRivalry ? 1 : 0) - (a.isRivalry ? 1 : 0));
      for (let week = 1; week <= 15; week++) {
        const candidates = order
          .filter((e) => !e.week)
          .map((e) => ({ e, score: prefScore(e, week) }))
          .filter((x) => x.score > -0.5)
          .sort((a, b) => b.score - a.score || rng() - 0.5);
        for (const { e } of candidates) {
          if (e.week) continue;
          if (weekSlots[e.homeId].has(week) || weekSlots[e.awayId].has(week)) continue;
          weekSlots[e.homeId].add(week);
          weekSlots[e.awayId].add(week);
          e.week = week;
          assigned.push(e);
        }
      }
      // Any leftovers: place in any week both teams are free
      for (const e of order) {
        if (e.week) continue;
        for (let week = 1; week <= 16; week++) {
          if (weekSlots[e.homeId].has(week) || weekSlots[e.awayId].has(week)) continue;
          weekSlots[e.homeId].add(week);
          weekSlots[e.awayId].add(week);
          e.week = week;
          assigned.push(e);
          break;
        }
      }
      const stranded = order.filter((e) => !e.week).length;
      return { edges: assigned, stranded, confNeed, totalNeed, rng, year };
    }

    // Retry until every game has a week
    let best = null;
    for (let run = 0; run < 24; run++) {
      let res = null;
      try {
        res = attempt(run);
      } catch (err) {
        // A single bad attempt (e.g. an odd leftover) must not kill the season.
        console.warn("schedule attempt " + run + " failed", err);
        continue;
      }
      if (!best || res.stranded < best.stranded) best = res;
      if (res.stranded === 0) break;
    }
    if (!best) throw new Error("Could not generate a schedule for " + year);

    const rng = best.rng;
    const edges = best.edges;

    function isoDate(week) {
      const start = new Date(Date.UTC(year, 7, 28));
      while (start.getUTCDay() !== 6) start.setUTCDate(start.getUTCDate() + 1);
      const d = new Date(start);
      d.setUTCDate(d.getUTCDate() + (week - 1) * 7);
      return d.toISOString().replace(".000Z", "Z");
    }

    const schedules = {};
    for (const id of fbsIds) schedules[id] = [];
    const games = [];
    let eventSeq = 0;

    for (const e of edges) {
      eventSeq++;
      const eventId = "gen-" + year + "-" + eventSeq;
      const home = teams[e.homeId] || {};
      const away = teams[e.awayId] || {};
      const week = e.week || 1;
      const date = isoDate(week);
      const game = {
        eventId,
        date,
        week,
        homeId: e.homeId,
        awayId: e.awayId,
        neutralSite: !!e.neutralSite,
        name: (away.name || "Away") + (e.neutralSite ? " vs " : " at ") + (home.name || "Home"),
        shortName: (away.abbreviation || "AWAY") + (e.neutralSite ? " vs " : " @ ") + (home.abbreviation || "HOME"),
        homeIsFbs: fbsSet.has(e.homeId),
        awayIsFbs: fbsSet.has(e.awayId),
        generated: true,
        isConf: !!e.isConf,
        isRivalry: !!e.isRivalry,
      };
      games.push(game);

      function pushTeamView(tid, oppId, homeAway) {
        if (!schedules[tid]) return;
        const opp = teams[oppId] || {};
        schedules[tid].push({
          eventId,
          date,
          week,
          homeAway,
          neutralSite: !!e.neutralSite,
          opponentId: oppId,
          opponentName: opp.name || "Opponent",
          opponentAbbr: opp.abbreviation || "OPP",
          homeId: e.homeId,
          awayId: e.awayId,
          name: game.name,
          shortName: game.shortName,
          generated: true,
          isConf: !!e.isConf,
          isRivalry: !!e.isRivalry,
        });
      }
      if (fbsSet.has(e.homeId)) pushTeamView(e.homeId, e.awayId, e.neutralSite ? "neutral" : "home");
      if (fbsSet.has(e.awayId)) pushTeamView(e.awayId, e.homeId, e.neutralSite ? "neutral" : "away");
    }

    for (const id of fbsIds) schedules[id].sort((a, b) => a.week - b.week || a.date.localeCompare(b.date));
    games.sort((a, b) => a.week - b.week || a.date.localeCompare(b.date));

    const confCounts = {};
    for (const id of fbsIds) {
      const c = teams[id].conferenceId;
      const n = (schedules[id] || []).filter((g) => g.isConf).length;
      if (!confCounts[c]) confCounts[c] = [];
      confCounts[c].push(n);
    }

    return {
      year,
      schedules,
      games,
      meta: {
        rivalryCount: edges.filter((e) => e.isRivalry).length,
        totalGames: games.length,
        stranded: best.stranded,
        confTargets: CONF_GAME_TARGETS,
        confCounts,
      },
    };
  }

  global.CFBSim = {
    simulateGame,
    teamRecord,
    conferenceRecord,
    computeTop25,
    accumulateSeasonStats,
    teamSeasonTotals,
    isPowerOrND,
    confPrestige,
    hashSeed,
    conferenceStandings,
    buildConferenceChampionships,
    selectCfpField,
    buildPostseason,
    buildQuarterfinals,
    buildSemifinals,
    buildChampionship,
    seasonRecap,
    winnerId,
    generateSeasonSchedule,
    normalizeClass,
    CONF_GAME_TARGETS,
    POWER4,
    G6,
    BOWL_POOL,
  };
})(window);
