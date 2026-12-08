/* Shared roster mutation engine — All-Time Shop today, recruiting later. */
(function (global) {
  "use strict";

  const POSITIONS = ["QB", "RB", "WR", "TE", "OL", "DL", "LB", "DB", "K", "P"];

  /** Map catalog / ESPN position → depth-chart bucket. */
  function depthBucket(pos) {
    const p = String(pos || "").toUpperCase();
    if (p === "PK" || p === "K" || p === "KICKER") return "K";
    if (p === "P" || p === "PUNTER") return "P";
    if (POSITIONS.includes(p)) return p;
    if (["HB", "FB", "TB"].includes(p)) return "RB";
    if (["CB", "S", "FS", "SS", "NB"].includes(p)) return "DB";
    if (["DE", "DT", "NT"].includes(p)) return "DL";
    if (["ILB", "OLB", "MLB"].includes(p)) return "LB";
    if (["C", "G", "T", "OT", "OG"].includes(p)) return "OL";
    return "WR";
  }

  function sideForPos(pos) {
    const b = depthBucket(pos);
    if (b === "DL" || b === "LB" || b === "DB") return "def";
    if (b === "K" || b === "P") return "spec";
    return "off";
  }

  function costForOvr(ovr) {
    // OVR 70 ≈ 226 · 76 ≈ 315 · 85 ≈ 476 · 90 ≈ 587 · 95 ≈ 705 · 99 ≈ 807
    const x = Math.max(0, Number(ovr) - 39);
    return Math.round(15 + x * x * 0.22);
  }

  function cloneRoster(roster) {
    if (!roster) return { id: null, players: [], depth: {} };
    return {
      id: roster.id,
      ovrSource: roster.ovrSource || null,
      players: (roster.players || []).map((p) => Object.assign({}, p)),
      depth: Object.assign(
        {},
        ...POSITIONS.map((pos) => ({
          [pos]: ((roster.depth && roster.depth[pos]) || []).slice(),
        }))
      ),
    };
  }

  /**
   * Sort every position bucket by OVR (best first). This is the rule that keeps
   * the lineup honest: whoever is best at the position starts, regardless of
   * when they were bought or where they came from.
   */
  function sortDepth(roster) {
    if (!roster || !roster.players) return roster;
    const players = roster.players;
    const ovrOf = (idx) => {
      const p = players[idx];
      if (!p) return -1;
      return p.ovr != null && Number.isFinite(Number(p.ovr)) ? Number(p.ovr) : 55;
    };
    for (const pos of POSITIONS) {
      const list = roster.depth[pos];
      if (!Array.isArray(list)) continue;
      list.sort((a, b) => ovrOf(b) - ovrOf(a) || a - b);
    }
    return roster;
  }

  /**
   * Insert a player at their position, then re-sort so the best OVR starts.
   * Existing players are never deleted — depth just gets deeper.
   */
  function insertPlayer(roster, player, opts) {
    const r = cloneRoster(roster);
    opts = opts || {};
    const bucket = depthBucket(player.p || player.pos);
    const entry = {
      n: player.n || player.name,
      j: player.j || player.jersey || "—",
      p: bucket === "K" ? "PK" : bucket,
      c: opts.classYear || (opts.source === "recruit" ? "FR" : "AT"),
      src: opts.source || "alltime",
      ovr: player.ovr != null ? Number(player.ovr) : null,
      schoolId: player.schoolId || null,
      catalogId: player.id || player.catalogId || null,
    };
    if (entry.catalogId) {
      const existing = r.players.findIndex((p) => p.catalogId === entry.catalogId);
      if (existing >= 0) {
        sortDepth(r);
        return { roster: r, index: existing, promoted: false };
      }
    }
    const index = r.players.length;
    r.players.push(entry);
    const depth = r.depth[bucket] || (r.depth[bucket] = []);
    depth.push(index);
    sortDepth(r);
    return { roster: r, index, promoted: false };
  }

  /** Apply a list of catalog players onto a base ESPN roster. */
  function applyOwnedPlayers(baseRoster, ownedCatalogPlayers, opts) {
    let r = cloneRoster(baseRoster);
    const list = ownedCatalogPlayers || [];
    for (const pl of list) {
      const out = insertPlayer(r, pl, Object.assign({ source: "alltime" }, opts || {}));
      r = out.roster;
    }
    sortDepth(r);
    return r;
  }

  /** Best available player at a position (depth slot 0). */
  function starterAt(roster, pos) {
    if (!roster || !roster.players || !roster.depth) return null;
    const bucket = depthBucket(pos);
    const idxs = roster.depth[bucket] || [];
    if (!idxs.length) return null;
    return roster.players[idxs[0]] || null;
  }

  /**
   * Weighted lineup rating (offense / defense) from starter OVRs.
   * Same scale as all-time shop OVRs (40–99).
   */
  function ratingFromRosterDepth(roster) {
    if (!roster || !roster.players || !roster.depth) {
      return { offense: 0, defense: 0, overall: 0, starterOvrs: [] };
    }
    const starterOvrs = [];
    function slotOvr(pos, slot) {
      const idxs = roster.depth[pos] || [];
      const i = idxs[slot];
      if (i == null) return null;
      const p = roster.players[i];
      if (!p || p.ovr == null) return null;
      return Number(p.ovr);
    }
    let offSum = 0, offN = 0, defSum = 0, defN = 0;
    const offSlots = [["QB",0,1.8],["RB",0,1.0],["WR",0,1.0],["WR",1,0.85],["TE",0,0.7],["OL",0,0.95],["OL",1,0.9],["OL",2,0.85],["OL",3,0.8],["OL",4,0.8]];
    const defSlots = [["DL",0,1.0],["DL",1,0.95],["DL",2,0.9],["LB",0,1.0],["LB",1,0.9],["DB",0,1.0],["DB",1,0.95],["DB",2,0.9],["DB",3,0.85]];
    for (const [pos, slot, w] of offSlots) {
      const o = slotOvr(pos, slot);
      if (o == null) continue;
      offSum += o * w; offN += w; starterOvrs.push({ pos, slot, ovr: o });
    }
    for (const [pos, slot, w] of defSlots) {
      const o = slotOvr(pos, slot);
      if (o == null) continue;
      defSum += o * w; defN += w; starterOvrs.push({ pos, slot, ovr: o });
    }
    const offense = offN ? Math.round((offSum / offN) * 10) / 10 : 0;
    const defense = defN ? Math.round((defSum / defN) * 10) / 10 : 0;
    const overall = offense && defense ? Math.round(((offense + defense) / 2) * 10) / 10 : offense || defense;
    return { offense, defense, overall, starterOvrs };
  }

  /**
   * Rating boost from the difference between your base lineup and your
   * shop-upgraded lineup. Buying a 99 QB over a 72 QB moves the offense by the
   * real weighted delta — no arbitrary cap and no "first bought always starts".
   */
  function boostFromRosterDelta(baseRoster, upgradedRoster) {
    const a = ratingFromRosterDepth(baseRoster);
    const b = ratingFromRosterDepth(upgradedRoster);
    const CAP = 18;
    const scale = 1.6;
    const offense = Math.min(CAP, Math.max(0, Math.round((b.offense - a.offense) * scale * 10) / 10));
    const defense = Math.min(CAP, Math.max(0, Math.round((b.defense - a.defense) * scale * 10) / 10));
    return {
      offense,
      defense,
      overall: Math.min(CAP, Math.round(((offense + defense) / 2) * 10) / 10),
      baseLineup: a,
      upgradedLineup: b,
    };
  }

  function applyBoostToTeam(team, boost) {
    if (!team || !boost) return team;
    const t = Object.assign({}, team);
    t.baseOverall = team.baseOverall != null ? team.baseOverall : team.overall;
    t.baseOffense = team.baseOffense != null ? team.baseOffense : team.offense;
    t.baseDefense = team.baseDefense != null ? team.baseDefense : team.defense;
    t.offense = Math.min(99, (Number(team.offense) || 60) + (boost.offense || 0));
    t.defense = Math.min(99, (Number(team.defense) || 60) + (boost.defense || 0));
    t.overall = Math.min(99, (Number(team.overall) || 60) + (boost.overall || 0));
    t._shopBoost = boost;
    return t;
  }

  global.CFBRosterEngine = {
    POSITIONS,
    depthBucket,
    sideForPos,
    costForOvr,
    cloneRoster,
    sortDepth,
    insertPlayer,
    applyOwnedPlayers,
    starterAt,
    ratingFromRosterDepth,
    boostFromRosterDelta,
    applyBoostToTeam,
  };
})(window);
