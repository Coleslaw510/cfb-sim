/* CFB Dynasty — app controller (UI, state, sim driver) */
(function () {
  "use strict";

  const STORAGE_KEY = "cfb-sim-2026-v9";
  const LEGACY_KEYS = [
    "cfb-sim-2026-v1", "cfb-sim-2026-v2", "cfb-sim-2026-v3", "cfb-sim-2026-v4",
    "cfb-sim-2026-v5", "cfb-sim-2026-v6", "cfb-sim-2026-v7", "cfb-sim-2026-v8",
  ];
  const POS_ORDER = ["QB", "RB", "WR", "TE", "OL", "DL", "LB", "DB", "K", "P"];
  const POS_LABEL = {
    QB: "Quarterbacks", RB: "Running backs", WR: "Wide receivers", TE: "Tight ends",
    OL: "Offensive line", DL: "Defensive line", LB: "Linebackers", DB: "Secondary",
    K: "Kickers", P: "Punters",
  };
  const ROUND_LABEL = {
    "conf-champ": "Conference championships",
    "cfp-first": "CFP first round",
    "bowl": "Bowl season",
    "cfp-quarters": "CFP quarterfinals",
    "cfp-semis": "CFP semifinals",
    "cfp-championship": "National championship",
  };
  const ROUND_ORDER = ["cfp-first", "cfp-quarters", "cfp-semis", "cfp-championship"];

  let DATA = null;
  let ALLTIME = null;

  function createFreshState() {
    return {
      teamId: null,
      seasonYear: 2026,
      currentWeek: 1,
      results: {},
      seasonSeed: Date.now() % 1e9,
      phase: "regular",
      postseason: null,
      history: [],
      generatedSchedule: null,
      coins: typeof CFBEconomy !== "undefined" ? CFBEconomy.STARTING_COINS : 500,
      ownedPlayerIds: [],
      claimedGoals: {},
      lastSeasonPayout: null,
      nonConfOverrides: {},
      createdAt: new Date().toISOString(),
    };
  }

  let state = createFreshState();
  let currentView = "mode";
  let activeTab = "season";
  let leagueSub = "standings";
  let statsSub = "team";
  let leagueConf = null;
  let shopFilter = { q: "", teamId: "", pos: "", sort: "ovr", afford: false, limit: 60, seen: false };
  let boardCache = { entries: [], updatedAt: null, sort: "score", selectedId: null, loaded: false };
  let boostCache = { key: null, boost: null };

  const rosterPromises = new Map();
  const rosterData = new Map();
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  /* ------------------------------------------------------------------ */
  /* Small utilities                                                     */
  /* ------------------------------------------------------------------ */
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function clamp(n, lo, hi) { return Math.min(hi, Math.max(lo, n)); }
  function recStr(w, l) { return w + "–" + l; }
  function pct(w, l) { const g = w + l; return g ? (w / g).toFixed(3).replace(/^0/, "") : ".000"; }
  function signed(n, digits) {
    const v = Number(n) || 0;
    const s = v.toFixed(digits == null ? 1 : digits);
    return v > 0 ? "+" + s : s;
  }
  function fmtDate(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }
  function logoFor(id) {
    const t = DATA && DATA.teams[id];
    return (t && t.logo) || "https://a.espncdn.com/i/teamlogos/ncaa/500/" + id + ".png";
  }
  function teamName(id) {
    const t = DATA && DATA.teams[id];
    if (!t) return "TBD";
    return t.shortName || t.name || "TBD";
  }
  function teamFull(id) {
    const t = DATA && DATA.teams[id];
    return t ? t.name : "TBD";
  }
  function nextFrame() {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }
  function toast(msg) {
    const el = $("#toast");
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { el.hidden = true; }, 2600);
  }
  function busy(label, detail) {
    const el = $("#busy");
    $("#busyLabel").textContent = label || "Working…";
    $("#busyDetail").textContent = detail || "";
    el.hidden = false;
  }
  function busyDetail(text) { $("#busyDetail").textContent = text || ""; }
  function busyOff() { $("#busy").hidden = true; }

  /* ------------------------------------------------------------------ */
  /* Persistence                                                         */
  /* ------------------------------------------------------------------ */
  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      console.warn("save failed", e);
      toast("Save failed — storage full. Try a full reset.");
    }
  }

  function load() {
    try {
      let raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        for (let i = LEGACY_KEYS.length - 1; i >= 0; i--) {
          const legacy = localStorage.getItem(LEGACY_KEYS[i]);
          if (legacy) { raw = legacy; break; }
        }
      }
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return;
      state = Object.assign(createFreshState(), parsed);
      if (!Array.isArray(state.history)) state.history = [];
      if (!Array.isArray(state.ownedPlayerIds)) state.ownedPlayerIds = [];
      if (!state.claimedGoals || typeof state.claimedGoals !== "object") state.claimedGoals = {};
      if (!state.nonConfOverrides || typeof state.nonConfOverrides !== "object") state.nonConfOverrides = {};
      if (!state.results || typeof state.results !== "object") state.results = {};
      if (typeof state.coins !== "number" || !isFinite(state.coins)) state.coins = 500;
      if (!state.phase) state.phase = "regular";
      if (!state.seasonYear) state.seasonYear = 2026;
    } catch (e) {
      console.warn("load failed", e);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Data access                                                         */
  /* ------------------------------------------------------------------ */
  function team(id) { return DATA && DATA.teams ? DATA.teams[id] : null; }
  function fbsTeams() { return DATA.fbsTeamIds.map((id) => DATA.teams[id]).filter(Boolean); }
  function resultsList() { return Object.values(state.results || {}); }
  function maxWeek() { return Math.max.apply(null, DATA.weeks.map((w) => w.week)); }
  function isUserGame(g) { return String(g.homeId) === String(state.teamId) || String(g.awayId) === String(state.teamId); }

  function usesGeneratedSchedule() { return (state.seasonYear || 2026) > 2026; }

  function ensureGeneratedSchedule() {
    if (!usesGeneratedSchedule()) { state.generatedSchedule = null; return null; }
    if (state.generatedSchedule && state.generatedSchedule.year === state.seasonYear &&
        state.generatedSchedule.games && state.generatedSchedule.schedules) {
      return state.generatedSchedule;
    }
    const pack = CFBSim.generateSeasonSchedule({
      teams: DATA.teams,
      fbsTeamIds: DATA.fbsTeamIds,
      year: state.seasonYear,
      seasonSeed: (state.seasonSeed ^ CFBSim.hashSeed("sched|" + state.seasonYear)) >>> 0,
    });
    state.generatedSchedule = {
      year: pack.year,
      schedules: pack.schedules,
      games: pack.games,
      meta: pack.meta || null,
    };
    return state.generatedSchedule;
  }

  function baseGames() {
    if (usesGeneratedSchedule()) {
      const pack = ensureGeneratedSchedule();
      if (pack) return pack.games;
    }
    return DATA.games;
  }

  let activeCache = { key: null, games: null, schedules: null };
  function activeKey() {
    return [state.seasonYear, usesGeneratedSchedule() ? "gen" : "base",
      JSON.stringify(state.nonConfOverrides || {})].join("|");
  }

  /** Base games with the user's non-conference swaps applied. */
  function activeGames() {
    const key = activeKey();
    if (activeCache.key === key) return activeCache.games;
    const base = baseGames();
    const ov = state.nonConfOverrides || {};
    const hasOv = Object.keys(ov).length && state.teamId;
    const games = hasOv
      ? base.map((g) => {
          const o = ov[g.eventId];
          if (!o) return g;
          const mineHome = String(g.homeId) === String(state.teamId);
          const opp = DATA.teams[o.opponentId];
          const patch = mineHome
            ? { awayId: o.opponentId, awayIsFbs: !!(opp && opp.isFbs) }
            : { homeId: o.opponentId, homeIsFbs: !!(opp && opp.isFbs) };
          return Object.assign({}, g, patch);
        })
      : base;
    activeCache = { key, games, schedules: null };
    return games;
  }

  /** Team schedules derived from the active game list (keeps overrides honest). */
  function activeSchedules() {
    const key = activeKey();
    if (activeCache.key === key && activeCache.schedules) return activeCache.schedules;
    const games = activeGames();
    const out = {};
    for (const id of DATA.fbsTeamIds) out[id] = [];
    for (const g of games) {
      const sides = [
        { tid: String(g.homeId), opp: String(g.awayId), ha: g.neutralSite ? "neutral" : "home" },
        { tid: String(g.awayId), opp: String(g.homeId), ha: g.neutralSite ? "neutral" : "away" },
      ];
      for (const s of sides) {
        if (!out[s.tid]) continue;
        const opp = DATA.teams[s.opp] || {};
        out[s.tid].push({
          eventId: g.eventId,
          date: g.date,
          week: g.week,
          homeAway: s.ha,
          neutralSite: !!g.neutralSite,
          opponentId: s.opp,
          opponentName: opp.name || "Opponent",
          opponentAbbr: opp.abbreviation || "OPP",
          homeId: g.homeId,
          awayId: g.awayId,
          name: g.name,
          shortName: g.shortName,
          isConf: isConfMatchup(g.homeId, g.awayId),
        });
      }
    }
    for (const id of Object.keys(out)) {
      out[id].sort((a, b) => a.week - b.week || String(a.date || "").localeCompare(String(b.date || "")));
    }
    if (activeCache.key === key) activeCache.schedules = out;
    return out;
  }

  function isConfMatchup(a, b) {
    const x = team(a);
    const y = team(b);
    if (!x || !y) return false;
    if (x.conferenceId === "18" || y.conferenceId === "18") return false;
    return String(x.conferenceId) === String(y.conferenceId);
  }

  /* ------------------------------------------------------------------ */
  /* Rosters + shop boost                                                */
  /* ------------------------------------------------------------------ */
  function loadRoster(id) {
    const key = String(id);
    if (DATA && DATA.fbsTeamIds && DATA.fbsTeamIds.indexOf(key) < 0) {
      // FCS opponents have no roster file; the sim falls back to generated names.
      rosterData.set(key, null);
      return Promise.resolve(null);
    }
    if (rosterData.has(key)) return Promise.resolve(rosterData.get(key));
    if (rosterPromises.has(key)) return rosterPromises.get(key);
    const p = fetch("data/rosters/" + key + ".json")
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => { rosterData.set(key, json); return json; })
      .catch(() => null);
    rosterPromises.set(key, p);
    return p;
  }

  async function loadRosters(ids, onProgress) {
    const unique = Array.from(new Set(ids.map(String))).filter((id) => !rosterData.has(id));
    if (!unique.length) return;
    let done = 0;
    const CONC = 8;
    let cursor = 0;
    async function worker() {
      while (cursor < unique.length) {
        const id = unique[cursor++];
        await loadRoster(id);
        done++;
        if (onProgress) onProgress(done, unique.length);
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONC, unique.length) }, worker));
  }

  function ownedCatalogPlayers() {
    if (!ALLTIME || !ALLTIME.players) return [];
    const set = new Set((state.ownedPlayerIds || []).map(String));
    return ALLTIME.players.filter((p) => set.has(String(p.id)));
  }

  async function effectiveRoster(teamId) {
    const base = await loadRoster(teamId);
    if (!base) return null;
    if (String(teamId) !== String(state.teamId)) return base;
    const owned = ownedCatalogPlayers();
    if (!owned.length) return CFBRosterEngine.sortDepth(CFBRosterEngine.cloneRoster(base));
    return CFBRosterEngine.applyOwnedPlayers(base, owned, { source: "alltime" });
  }

  async function computeBoost() {
    if (!state.teamId) return null;
    const key = String(state.teamId) + "|" + (state.ownedPlayerIds || []).slice().sort().join(",");
    if (boostCache.key === key) return boostCache.boost;
    const base = await loadRoster(state.teamId);
    if (!base) return null;
    const owned = ownedCatalogPlayers();
    const upgraded = owned.length ? CFBRosterEngine.applyOwnedPlayers(base, owned) : base;
    const boost = CFBRosterEngine.boostFromRosterDelta(base, upgraded);
    boostCache = { key, boost };
    return boost;
  }

  /** Team ratings with the shop boost applied for the user's program. */
  async function effectiveTeam(teamId) {
    const t = team(teamId);
    if (!t) return null;
    if (String(teamId) !== String(state.teamId)) return t;
    const boost = await computeBoost();
    if (!boost || (!boost.offense && !boost.defense)) return t;
    return CFBRosterEngine.applyBoostToTeam(t, boost);
  }

  function stubTeam(id, label) {
    return {
      id, name: label, shortName: label, abbreviation: "UNK",
      offense: 52, defense: 52, overall: 52,
      logo: logoFor(id),
    };
  }

  /* ------------------------------------------------------------------ */
  /* Poll helpers                                                        */
  /* ------------------------------------------------------------------ */
  let pollCache = { key: null, ranked: null };
  function rankedPoll(weekOverride) {
    const week = weekOverride != null ? weekOverride : state.currentWeek;
    const key = [week, Object.keys(state.results || {}).length, state.seasonYear, activeKey()].join("|");
    if (pollCache.key === key) return pollCache.ranked;
    const ranked = CFBSim.computeTop25(
      DATA.fbsTeamIds, DATA.teams, resultsList(), activeSchedules(), week
    );
    pollCache = { key, ranked };
    return ranked;
  }
  function rankMap(weekOverride) {
    const map = {};
    for (const row of rankedPoll(weekOverride)) {
      if (row.rank <= 25) map[row.id] = row.rank;
    }
    return map;
  }
  function userRank() {
    const row = rankedPoll().find((r) => String(r.id) === String(state.teamId));
    return row && row.rank <= 25 ? row.rank : null;
  }
  function invalidatePolls() { pollCache = { key: null, ranked: null }; }

  /* ------------------------------------------------------------------ */
  /* Records                                                             */
  /* ------------------------------------------------------------------ */
  function userRecord() {
    if (!state.teamId) return { w: 0, l: 0 };
    const r = CFBSim.teamRecord(resultsList(), state.teamId);
    return { w: r.w, l: r.l };
  }
  function userConfRecord() {
    if (!state.teamId) return { w: 0, l: 0 };
    return CFBSim.conferenceRecord(resultsList(), state.teamId, DATA.teams);
  }
  function userRegularRecord() {
    const r = CFBSim.teamRecord(resultsList(), state.teamId, { regularOnly: true });
    return { w: r.w, l: r.l };
  }
  function userGamesPlayed() {
    return resultsList().filter((g) => isUserGame(g)).length;
  }
  function userSchedule() {
    return (activeSchedules()[state.teamId] || []).slice();
  }
  function nextUserGame() {
    return userSchedule().find((g) => !state.results[g.eventId]) || null;
  }
  function lastUserResult() {
    const mine = resultsList().filter((g) => isUserGame(g));
    if (!mine.length) return null;
    return mine[mine.length - 1];
  }
  function postseasonGames() {
    return (state.postseason && state.postseason.games) || [];
  }
  function userPostseasonGames() {
    return postseasonGames().filter((g) => isUserGame(g) && state.results[g.eventId]);
  }

  /* ------------------------------------------------------------------ */
  /* Simulation driver                                                   */
  /* ------------------------------------------------------------------ */
  async function simGame(g) {
    const home = (await effectiveTeam(g.homeId)) || stubTeam(g.homeId, "Home");
    const away = (await effectiveTeam(g.awayId)) || stubTeam(g.awayId, "Away");
    const homeRoster = String(g.homeId) === String(state.teamId)
      ? await effectiveRoster(g.homeId)
      : rosterData.get(String(g.homeId)) || null;
    const awayRoster = String(g.awayId) === String(state.teamId)
      ? await effectiveRoster(g.awayId)
      : rosterData.get(String(g.awayId)) || null;
    return CFBSim.simulateGame(home, away, {
      eventId: g.eventId,
      week: g.week != null ? g.week : "PS",
      neutralSite: !!g.neutralSite,
      seasonSeed: state.seasonSeed,
      homeRoster,
      awayRoster,
      label: g.label || null,
      bowl: g.bowl || null,
      round: g.round || null,
    });
  }

  async function simGames(games, label) {
    let count = 0;
    let userBox = null;
    for (const g of games) {
      if (state.results[g.eventId]) continue;
      if (!g.homeId || !g.awayId) continue;
      const box = await simGame(g);
      state.results[g.eventId] = box;
      count++;
      if (isUserGame(g)) userBox = box;
      if (count % 10 === 0) {
        busyDetail(label + " · " + count + "/" + games.length + " games");
        await nextFrame();
      }
    }
    return { count, userBox };
  }

  async function simRegularWeek(week) {
    const games = activeGames().filter((g) => g.week === week && !state.results[g.eventId]);
    const ids = [];
    for (const g of games) { ids.push(g.homeId, g.awayId); }
    await loadRosters(ids, (done, total) => busyDetail("Loading rosters " + done + "/" + total));
    const out = await simGames(games, "Week " + week);
    state.currentWeek = week + 1;
    while (state.currentWeek <= maxWeek() && !activeGames().some((g) => g.week === state.currentWeek)) {
      state.currentWeek++;
    }
    invalidatePolls();
    save();
    return out;
  }

  function beginPostseason() {
    const ccGames = CFBSim.buildConferenceChampionships(
      DATA.fbsTeamIds, DATA.teams, resultsList(), DATA.conferences
    );
    state.postseason = { games: ccGames.slice(), field: null, pkg: null };
    state.phase = "conf-champ";
    save();
    return ccGames.length;
  }

  function conferenceChamps() {
    const champs = {};
    for (const conf of DATA.conferences) {
      if (conf.id === "18") continue;
      const standings = CFBSim.conferenceStandings(conf.id, DATA.fbsTeamIds, DATA.teams, resultsList());
      if (standings.length) champs[conf.id] = standings[0].team.id;
    }
    for (const g of resultsList()) {
      if (g.round !== "conf-champ") continue;
      champs[String(g.eventId).replace("cc-", "")] = CFBSim.winnerId(g);
    }
    return champs;
  }

  function afterConfChamps() {
    const ranked = CFBSim.computeTop25(
      DATA.fbsTeamIds, DATA.teams, resultsList(), activeSchedules(), maxWeek() + 1
    );
    const champs = conferenceChamps();
    const pkg = CFBSim.buildPostseason(ranked, DATA.teams, champs, DATA.postseasonMeta, resultsList());
    state.postseason.pkg = pkg;
    state.postseason.field = pkg.field;
    state.postseason.conferenceChamps = champs;
    state.postseason.games = (state.postseason.games || []).concat(pkg.firstRound, pkg.bowls);
    state.phase = "cfp-first";
    invalidatePolls();
    save();
  }

  function afterFirstRound() {
    const pkg = state.postseason.pkg;
    const seedMap = {};
    pkg.field.forEach((f) => { seedMap[f.seed] = f.teamId; });
    const quarters = CFBSim.buildQuarterfinals(pkg, state.results, seedMap);
    state.postseason.games = postseasonGames().filter((g) => g.round !== "cfp-quarters").concat(quarters);
    const bowlsPending = postseasonGames().some((g) => g.round === "bowl" && !state.results[g.eventId]);
    state.phase = bowlsPending ? "bowls" : "cfp-quarters";
    save();
  }

  function afterQuarters() {
    const pkg = state.postseason.pkg;
    const qf = {};
    for (const g of postseasonGames()) {
      if (g.round === "cfp-quarters" && state.results[g.eventId]) qf[g.eventId] = state.results[g.eventId];
    }
    const semis = CFBSim.buildSemifinals(qf, pkg);
    state.postseason.games = postseasonGames().filter((g) => g.round !== "cfp-semis").concat(semis);
    state.phase = "cfp-semis";
    save();
  }

  function afterSemis() {
    const pkg = state.postseason.pkg;
    const sf = {};
    for (const g of postseasonGames()) {
      if (g.round === "cfp-semis" && state.results[g.eventId]) sf[g.eventId] = state.results[g.eventId];
    }
    const champ = CFBSim.buildChampionship(sf, pkg);
    state.postseason.games = postseasonGames().filter((g) => g.round !== "cfp-championship").concat([champ]);
    state.phase = "cfp-championship";
    save();
  }

  async function simPostseasonStep() {
    const roundByPhase = {
      "conf-champ": "conf-champ",
      "cfp-first": "cfp-first",
      "bowls": "bowl",
      "cfp-quarters": "cfp-quarters",
      "cfp-semis": "cfp-semis",
      "cfp-championship": "cfp-championship",
    };
    const round = roundByPhase[state.phase];
    if (!round) return null;
    const games = postseasonGames().filter(
      (g) => g.round === round && !state.results[g.eventId] && g.homeId && g.awayId
    );
    const ids = [];
    for (const g of games) ids.push(g.homeId, g.awayId);
    await loadRosters(ids, (done, total) => busyDetail("Loading rosters " + done + "/" + total));
    const out = await simGames(games, ROUND_LABEL[round] || "Postseason");

    if (state.phase === "conf-champ") afterConfChamps();
    else if (state.phase === "cfp-first") afterFirstRound();
    else if (state.phase === "bowls") { state.phase = "cfp-quarters"; save(); }
    else if (state.phase === "cfp-quarters") afterQuarters();
    else if (state.phase === "cfp-semis") afterSemis();
    else if (state.phase === "cfp-championship") { state.phase = "complete"; save(); }

    invalidatePolls();
    return Object.assign({ round }, out);
  }

  async function runAction(fn, label) {
    if (!state.teamId) return;
    busy(label);
    await nextFrame();
    try {
      const out = await fn();
      return out;
    } catch (err) {
      console.error(err);
      toast(err && err.message ? err.message : "Simulation error");
      return null;
    } finally {
      busyOff();
    }
  }

  function phaseTitle() {
    switch (state.phase) {
      case "regular": return state.currentWeek > maxWeek() ? "Regular season complete" : "Week " + state.currentWeek;
      case "conf-champ": return "Conference championships";
      case "cfp-first": return "CFP first round";
      case "bowls": return "Bowl season";
      case "cfp-quarters": return "CFP quarterfinals";
      case "cfp-semis": return "CFP semifinals";
      case "cfp-championship": return "National championship";
      case "complete": return "Season complete";
      default: return "Season";
    }
  }

  function seasonFinished() {
    if (state.phase === "complete") awardSeasonCoinsIfNeeded();
  }

  async function advancePrimary() {
    if (!state.teamId) return;
    if (state.phase === "complete") { startNextSeason(); return; }
    const before = Object.keys(state.results).length;
    let label = phaseTitle();
    if (state.phase === "regular") {
      if (state.currentWeek > maxWeek()) {
        await runAction(async () => beginPostseason(), "Building postseason");
        switchTab("postseason");
        toast("Postseason set · conference championships");
        return;
      }
      label = "Simulating week " + state.currentWeek;
      const out = await runAction(() => simRegularWeek(state.currentWeek), label);
      invalidatePolls();
      renderTopbar();
      renderActive();
      if (out && out.userBox) {
        openBoxModal(out.userBox.eventId);
      } else if (out) {
        toast("Week complete · " + out.count + " games");
      }
      if (state.currentWeek > maxWeek()) toast("Regular season done — postseason is next");
      return;
    }
    const out = await runAction(() => simPostseasonStep(), "Simulating " + (ROUND_LABEL[state.phase] || "postseason"));
    invalidatePolls();
    renderTopbar();
    if (state.phase === "complete") {
      seasonFinished();
      switchTab("season");
      toast("Season complete");
    } else {
      renderActive();
      if (out && out.userBox) openBoxModal(out.userBox.eventId);
      else toast((ROUND_LABEL[out ? out.round : ""] || "Round") + " complete");
    }
    void before;
  }

  async function simWeeks(n) {
    if (!state.teamId) return;
    await runAction(async () => {
      let done = 0;
      while (done < n && state.phase === "regular" && state.currentWeek <= maxWeek()) {
        busyDetail("Week " + state.currentWeek + " · " + done + "/" + n);
        await simRegularWeek(state.currentWeek);
        done++;
        await nextFrame();
      }
      if (state.phase === "regular" && state.currentWeek > maxWeek()) beginPostseason();
    }, "Simulating " + n + " weeks");
    invalidatePolls();
    renderTopbar();
    renderActive();
    toast(n + " weeks simmed");
  }

  async function simToEndOfSeason() {
    if (!state.teamId || state.phase === "complete") return;
    await runAction(async () => {
      let guard = 0;
      while (state.phase !== "complete" && guard++ < 40) {
        if (state.phase === "regular") {
          if (state.currentWeek > maxWeek()) { beginPostseason(); continue; }
          busyDetail("Week " + state.currentWeek + " of " + maxWeek());
          await simRegularWeek(state.currentWeek);
        } else {
          busyDetail((ROUND_LABEL[state.phase] || "Postseason") + "…");
          await simPostseasonStep();
        }
        await nextFrame();
      }
    }, "Simulating to the end of the season");
    invalidatePolls();
    if (state.phase === "complete") seasonFinished();
    renderTopbar();
    switchTab("season");
    toast(state.phase === "complete" ? "Season complete" : "Stopped early — check the bracket");
  }

  /* ------------------------------------------------------------------ */
  /* Coin payout                                                         */
  /* ------------------------------------------------------------------ */
  function countTop25Wins(teamId) {
    let n = 0;
    const pollRows = CFBSim.computeTop25(DATA.fbsTeamIds, DATA.teams, resultsList(), activeSchedules(), state.currentWeek);
    const finalMap = {};
    for (const row of pollRows) if (row.rank <= 25) finalMap[row.id] = row.rank;
    for (const g of resultsList()) {
      if (!isUserGame(g)) continue;
      const mine = String(g.homeId) === String(teamId) ? g.homeScore : g.awayScore;
      const theirs = String(g.homeId) === String(teamId) ? g.awayScore : g.homeScore;
      if (mine <= theirs) continue;
      const oppId = String(g.homeId) === String(teamId) ? String(g.awayId) : String(g.homeId);
      if (finalMap[oppId] && finalMap[oppId] <= 25) n++;
    }
    return n;
  }

  function currentSeasonRecap() {
    const ranked = CFBSim.computeTop25(
      DATA.fbsTeamIds, DATA.teams, resultsList(), activeSchedules(), maxWeek() + 1
    );
    return CFBSim.seasonRecap(state.teamId, DATA.teams, resultsList(), ranked, state.postseason);
  }

  function awardSeasonCoinsIfNeeded() {
    if (state.phase !== "complete" || !state.teamId) return null;
    const year = String(state.seasonYear || 2026);
    if (!state.claimedGoals) state.claimedGoals = {};
    if (Object.prototype.hasOwnProperty.call(state.claimedGoals, year)) return state.lastSeasonPayout;
    const recap = currentSeasonRecap();
    const lines = CFBEconomy.evaluateSeasonGoals({
      teamId: state.teamId,
      results: resultsList(),
      recap,
      top25WinCount: countTop25Wins(state.teamId),
    });
    const total = CFBEconomy.payoutTotal(lines);
    state.coins = (state.coins || 0) + total;
    state.claimedGoals[year] = lines.map((l) => l.id + (l.count && l.count > 1 ? "x" + l.count : ""));
    state.lastSeasonPayout = { year: Number(year), total, lines };
    save();
    return state.lastSeasonPayout;
  }

  /* ------------------------------------------------------------------ */
  /* View switching                                                      */
  /* ------------------------------------------------------------------ */
  function showView(name) {
    currentView = name;
    const map = {
      mode: "#view-mode",
      picker: "#view-picker",
      season: "#view-season",
      shop: "#view-shop",
      leaderboard: "#view-leaderboard",
    };
    for (const key of Object.keys(map)) {
      const el = $(map[key]);
      if (el) el.hidden = key !== name;
    }
    window.scrollTo({ top: 0, behavior: "instant" in window ? "instant" : "auto" });
  }

  function showLanding() {
    showView("mode");
    const btn = $("#btnModeCFB");
    if (btn) btn.textContent = state.teamId ? "Continue dynasty" : "Start a dynasty";
    const saved = $("#landingSaved");
    if (saved) {
      if (state.teamId) {
        const rec = userRecord();
        saved.hidden = false;
        saved.innerHTML =
          '<div class="landing-card" style="cursor:default">' +
          '<span class="landing-kicker">Saved dynasty</span>' +
          '<strong>' + esc(teamName(state.teamId)) + " · " + esc(String(state.seasonYear)) + "</strong>" +
          '<span>' + esc(recStr(rec.w, rec.l)) + " · " + esc(phaseTitle()) + " · " + (state.coins || 0) + " coins</span>" +
          "</div>";
      } else {
        saved.hidden = true;
      }
    }
  }

  function showPicker() {
    showView("picker");
    renderPicker();
  }

  function showSeason() {
    showView("season");
    renderTopbar();
    switchTab(activeTab);
  }

  function switchTab(name, scroll) {
    activeTab = name;
    if (scroll) window.scrollTo({ top: 0, behavior: "instant" in window ? "instant" : "auto" });
    $$("#tabbar .tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
    const panels = { season: "#panel-season", team: "#panel-team", league: "#panel-league", stats: "#panel-stats", postseason: "#panel-postseason" };
    for (const key of Object.keys(panels)) {
      const el = $(panels[key]);
      if (el) el.hidden = key !== name;
    }
    const banner = $("#recapBanner");
    if (banner) banner.hidden = name !== "season" || state.phase !== "complete";
    renderActive();
  }

  function renderActive() {
    if (currentView !== "season") return;
    renderTopbar();
    if (activeTab === "season") renderSeason();
    else if (activeTab === "team") renderTeam();
    else if (activeTab === "league") renderLeague();
    else if (activeTab === "stats") renderStats();
    else if (activeTab === "postseason") renderPostseason();
  }

  /* ------------------------------------------------------------------ */
  /* Topbar                                                              */
  /* ------------------------------------------------------------------ */
  function renderTopbar() {
    if (!state.teamId || !DATA) return;
    const t = team(state.teamId) || {};
    const rec = userRecord();
    const rank = userRank();
    $("#topbarLogo").innerHTML = '<img src="' + esc(t.logo || logoFor(state.teamId)) + '" alt="" />';
    $("#topbarName").textContent = t.shortName || t.name || "Team";
    $("#topbarSub").textContent = state.seasonYear + " · " + recStr(rec.w, rec.l) + (rank ? " · #" + rank : "");
    $("#coinBalance").textContent = String(state.coins || 0);
    document.documentElement.style.setProperty("--team", t.color || "#4f8cff");
  }

  /* ------------------------------------------------------------------ */
  /* Season panel                                                        */
  /* ------------------------------------------------------------------ */
  function heroHtml() {
    const t = team(state.teamId) || {};
    const rec = userRecord();
    const conf = userConfRecord();
    const rank = userRank();
    const next = nextUserGame();
    const rankMapNow = rankMap();
    let nextInner = "";
    if (state.phase === "complete") {
      const recap = state.lastSeasonPayout;
      nextInner =
        '<div class="next-card"><div><div class="next-label">Season complete</div>' +
        '<div class="next-main"><span class="next-opp">' + esc(recStr(rec.w, rec.l)) + " final" +
        (rank ? " · #" + rank : "") + "</span></div>" +
        '<div class="next-meta">' + esc((recap && recap.total ? recap.total + " coins earned" : "Review the recap below")) + "</div></div>" +
        '<div class="next-side"><strong>' + esc(String(state.seasonYear)) + "</strong>season</div></div>";
    } else if (next) {
      const oppRank = rankMapNow[next.opponentId];
      const ha = next.homeAway === "neutral" ? "Neutral" : next.homeAway === "home" ? "Home" : "Away";
      nextInner =
        '<div class="next-card"><div><div class="next-label">Next game · Week ' + next.week + "</div>" +
        '<div class="next-main"><img src="' + esc(logoFor(next.opponentId)) + '" alt="" />' +
        '<div><div class="next-opp">' + (oppRank ? '<span class="rank-badge">' + oppRank + "</span> " : "") +
        esc(teamName(next.opponentId)) + "</div>" +
        '<div class="next-meta">' + esc(ha) + (next.isConf ? " · Conference" : "") +
        (next.neutralSite ? " · Neutral site" : "") + " · " + esc(fmtDate(next.date)) + "</div></div></div></div>" +
        '<div class="next-side"><strong>' + esc(recStr(rec.w, rec.l)) + "</strong>" + esc(conf.w + "–" + conf.l) + " conf</div></div>";
    } else {
      nextInner =
        '<div class="next-card"><div><div class="next-label">Postseason</div>' +
        '<div class="next-main"><span class="next-opp">' + esc(phaseTitle()) + "</span></div>" +
        '<div class="next-meta">Regular season finished ' + esc(recStr(rec.w, rec.l)) + "</div></div>" +
        '<div class="next-side"><strong>' + esc(recStr(rec.w, rec.l)) + "</strong>final</div></div>";
    }
    return (
      '<div class="hero"><div class="hero-top"><div class="hero-id">' +
      '<img class="hero-logo" src="' + esc(t.logo || logoFor(state.teamId)) + '" alt="" />' +
      '<div><div class="hero-name">' + esc(t.shortName || t.name || "Team") + "</div>" +
      '<div class="hero-sub">' + esc(t.conference || "") + " · " + esc(recStr(rec.w, rec.l)) +
      " (" + esc(conf.w + "–" + conf.l) + ") · " + esc(phaseTitle()) + "</div></div></div>" +
      (rank ? '<div class="hero-rank">#' + rank + "</div>" : "") +
      "</div>" + nextInner + "</div>"
    );
  }

  function actionsHtml() {
    const out = [];
    if (state.phase === "complete") {
      out.push('<button type="button" class="btn btn-primary" data-act="next-season">Start ' + (state.seasonYear + 1) + " season</button>");
      out.push('<button type="button" class="btn btn-gold" data-act="open-shop">Shop players · ' + (state.coins || 0) + " coins</button>");
      out.push('<button type="button" class="btn" data-act="open-board">All-Time Board</button>');
      return out.join("");
    }
    if (state.phase === "regular" && state.currentWeek > maxWeek()) {
      out.push('<button type="button" class="btn btn-primary" data-act="advance">Start postseason</button>');
    } else if (state.phase === "regular") {
      const week = state.currentWeek;
      const hasGame = userSchedule().some((g) => g.week === week && !state.results[g.eventId]);
      out.push('<button type="button" class="btn btn-primary" data-act="advance">' +
        (hasGame ? "Sim Week " + week : "Sim Week " + week + " (bye)") + "</button>");
    } else {
      out.push('<button type="button" class="btn btn-primary" data-act="advance">Sim ' +
        esc((ROUND_LABEL[state.phase] || "round").toLowerCase()) + "</button>");
    }
    if (state.phase === "regular") {
      out.push('<button type="button" class="btn" data-act="sim-4">Sim 4 weeks</button>');
    }
    out.push('<button type="button" class="btn" data-act="sim-end">Sim rest of season</button>');
    return out.join("");
  }

  function lastResultHtml() {
    const box = lastUserResult();
    if (!box) return "";
    const mine = String(box.homeId) === String(state.teamId) ? box.homeScore : box.awayScore;
    const theirs = String(box.homeId) === String(state.teamId) ? box.awayScore : box.homeScore;
    const oppId = String(box.homeId) === String(state.teamId) ? box.awayId : box.homeId;
    const won = mine > theirs;
    const label = box.bowl || box.label || ("Week " + box.week);
    return (
      '<div class="card" data-act="box" data-event="' + esc(box.eventId) + '" style="cursor:pointer">' +
      '<div class="card-head"><span class="card-title">Last game</span>' +
      '<span class="card-sub">' + esc(label) + " · box score</span></div>" +
      '<div class="row-between"><div class="row"><img src="' + esc(logoFor(oppId)) + '" alt="" style="width:30px;height:30px;object-fit:contain" />' +
      "<div><div style=\"font-weight:600\">" + (won ? "W" : "L") + " vs " + esc(teamName(oppId)) + "</div>" +
      '<div class="small muted">' + esc(mine + "–" + theirs) + (box.ot ? " (OT)" : "") + "</div></div></div>" +
      '<span class="result-chip ' + (won ? "win" : "loss") + '">' + (won ? "WIN" : "LOSS") + "</span></div></div>"
    );
  }

  function scheduleRowHtml(g, opts) {
    const res = state.results[g.eventId];
    const ranks = opts.ranks || {};
    const oppRank = ranks[g.opponentId];
    const ha = g.neutralSite ? "vs" : g.homeAway === "home" ? "vs" : "at";
    const isNext = !res && opts.nextId === g.eventId;
    const tags = [];
    if (g.isConf) tags.push("Conf");
    if (g.neutralSite) tags.push("Neutral");
    let resultHtml = '<span class="result-chip pending">—</span>';
    if (res) {
      const mine = String(res.homeId) === String(state.teamId) ? res.homeScore : res.awayScore;
      const theirs = String(res.homeId) === String(state.teamId) ? res.awayScore : res.homeScore;
      const won = mine > theirs;
      resultHtml = '<span class="result-chip ' + (won ? "win" : "loss") + '">' + (won ? "W " : "L ") + mine + "–" + theirs + "</span>";
    }
    return (
      '<button type="button" class="sched-row' + (isNext ? " sched-row--next" : "") + (g.round ? " sched-row--ps" : "") + '"' +
      ' data-act="' + (res ? "box" : "noop") + '" data-event="' + esc(g.eventId) + '">' +
      '<span class="sched-week">' + esc(g.round ? (g.bowl ? "Bowl" : "PS") : "Wk " + g.week) + "</span>" +
      '<span class="sched-main"><span class="sched-line">' +
      '<img src="' + esc(logoFor(g.opponentId)) + '" alt="" />' +
      (oppRank ? '<span class="rank-badge">' + oppRank + "</span>" : "") +
      '<span class="sched-opp">' + esc(ha) + " " + esc(teamName(g.opponentId)) + "</span></span>" +
      '<span class="sched-meta">' + esc(g.round ? (g.label || "") : fmtDate(g.date)) +
      tags.map((x) => '<span class="tag">' + x + "</span>").join("") + "</span></span>" +
      '<span class="sched-result">' + resultHtml + "</span></button>"
    );
  }

  function scheduleSectionHtml() {
    const ranks = rankMap();
    const sched = userSchedule();
    const next = nextUserGame();
    const rows = sched.map((g) => scheduleRowHtml(g, { ranks, nextId: next && next.eventId }));
    const ps = postseasonGames()
      .filter((g) => isUserGame(g))
      .map((g) => ({
        eventId: g.eventId, week: g.week, round: g.round, label: g.label, bowl: g.bowl,
        opponentId: String(g.homeId) === String(state.teamId) ? g.awayId : g.homeId,
        homeAway: String(g.homeId) === String(state.teamId) ? "home" : "away",
        neutralSite: !!g.neutralSite, date: null, isConf: false,
      }))
      .map((g) => scheduleRowHtml(g, { ranks, nextId: null }));
    return (
      '<div class="section-head"><h2>Schedule</h2><span class="card-sub">' +
      sched.length + " games</span></div>" +
      '<div class="sched">' + (rows.join("") || '<div class="empty">No games scheduled.</div>') +
      ps.join("") + "</div>" + (state.phase === "regular" ? nonConfEditorHtml() : "")
    );
  }

  function nonConfEditorHtml() {
    const sched = userSchedule();
    const nonConf = sched.filter((g) => !g.isConf);
    if (!nonConf.length) return "";
    const allGames = activeGames();
    const rows = nonConf.map((g) => {
      const busyIds = new Set();
      for (const x of allGames) {
        if (x.week !== g.week || x.eventId === g.eventId) continue;
        busyIds.add(String(x.homeId));
        busyIds.add(String(x.awayId));
      }
      const options = [];
      const fbs = [];
      const fcs = [];
      for (const id of Object.keys(DATA.teams)) {
        if (id === String(state.teamId) || busyIds.has(id)) continue;
        const t = DATA.teams[id];
        (t.isFbs ? fbs : fcs).push(t);
      }
      const sortFn = (a, b) => String(a.name).localeCompare(String(b.name));
      fbs.sort(sortFn); fcs.sort(sortFn);
      options.push('<optgroup label="FBS">');
      for (const t of fbs) options.push('<option value="' + esc(t.id) + '"' + (String(t.id) === String(g.opponentId) ? " selected" : "") + ">" + esc(t.name) + "</option>");
      options.push("</optgroup>");
      if (fcs.length) {
        options.push('<optgroup label="FCS">');
        for (const t of fcs) options.push('<option value="' + esc(t.id) + '"' + (String(t.id) === String(g.opponentId) ? " selected" : "") + ">" + esc(t.name) + "</option>");
        options.push("</optgroup>");
      }
      return (
        '<div class="editor-row"><span>Wk ' + g.week + "</span>" +
        '<select data-nonconf="' + esc(g.eventId) + '">' + options.join("") + "</select>" +
        '<span class="small muted">' + esc(g.homeAway === "home" ? "home" : "away") + "</span></div>"
      );
    });
    return (
      '<details class="editor"><summary>Non-conference schedule <span class="small muted">' +
      nonConf.length + " games</span></summary>" +
      '<div class="editor-body">' + rows.join("") +
      '<p class="small muted">Swaps apply before the game is played. The replaced team gets a bye; only teams free that week are listed.</p>' +
      "</div></details>"
    );
  }

  function historyHtml() {
    const hist = (state.history || []).slice().reverse();
    if (!hist.length) return "";
    return (
      '<div class="section-head"><h2>Dynasty history</h2><span class="card-sub">' + hist.length + " seasons</span></div>" +
      '<div class="history">' +
      hist.map((h) =>
        '<div class="history-row"><span class="yr">' + esc(h.year) + "</span>" +
        '<span class="tm"><img src="' + esc(logoFor(h.teamId)) + '" alt="" />' + esc(h.teamName) + "</span>" +
        '<span class="rec">' + esc(h.record) + "</span>" +
        '<span class="res">' + esc(h.bowlResult || "") + (h.finalRank ? " · #" + h.finalRank : "") + "</span></div>"
      ).join("") + "</div>"
    );
  }

  function recapBannerHtml() {
    if (state.phase !== "complete") return "";
    const recap = currentSeasonRecap();
    const payout = state.lastSeasonPayout;
    const t = team(state.teamId) || {};
    const lines = (payout && payout.lines) || [];
    return (
      '<div class="recap">' +
      '<div class="recap-head"><img src="' + esc(t.logo || logoFor(state.teamId)) + '" alt="" />' +
      "<div><div class=\"recap-title\">" + esc(String(state.seasonYear)) + " season complete</div>" +
      '<div class="recap-sub">' + esc(recap.name) + " · " + esc(recStr(recap.record.w, recap.record.l)) +
      (recap.finalRank ? " · Final #" + recap.finalRank : "") + "</div></div></div>" +
      '<div class="recap-bowl">' + esc(recap.bowlResult || "No bowl") + "</div>" +
      (lines.length
        ? '<div class="payout">' + lines.map((l) =>
            '<div class="payout-row"><span>' + esc(l.label) + (l.detail ? ' <span class="muted">(' + esc(l.detail) + ")</span>" : "") +
            '</span><span class="amt">+' + l.amount + "</span></div>").join("") +
          '<div class="payout-total"><span>Coins earned</span><span class="amt">+' + (payout.total || 0) + "</span></div></div>"
        : "") +
      '<div class="recap-actions">' +
      '<button type="button" class="btn btn-primary" data-act="next-season">Start ' + (state.seasonYear + 1) + " season</button>" +
      '<button type="button" class="btn btn-gold" data-act="open-shop">Spend ' + (state.coins || 0) + " coins</button>" +
      '<button type="button" class="btn" data-act="submit-board">Submit to board</button>' +
      '<button type="button" class="btn" data-act="tab" data-tab="postseason">Bracket</button>' +
      "</div></div>"
    );
  }

  function renderSeason() {
    if (!state.teamId) return;
    seasonFinished();
    const done = state.phase === "complete";
    $("#heroCard").innerHTML = done ? "" : heroHtml();
    $("#actionRow").innerHTML = done ? "" : actionsHtml();
    $("#lastResult").innerHTML = lastResultHtml();
    $("#scheduleSection").innerHTML = scheduleSectionHtml();
    $("#historySection").innerHTML = historyHtml();
    const banner = $("#recapBanner");
    const html = recapBannerHtml();
    banner.innerHTML = html;
    banner.hidden = !html;
    // Non-conference selects
    $$("[data-nonconf]").forEach((sel) => {
      sel.addEventListener("change", () => applyNonConfSwap(sel.dataset.nonconf, sel.value));
    });
  }

  function applyNonConfSwap(eventId, opponentId) {
    const g = activeGames().find((x) => String(x.eventId) === String(eventId));
    if (!g) return;
    if (state.results[eventId]) { toast("That game is already played"); return; }
    const base = baseGames().find((x) => String(x.eventId) === String(eventId));
    const originalOpp = base
      ? (String(base.homeId) === String(state.teamId) ? base.awayId : base.homeId)
      : null;
    if (String(opponentId) === String(originalOpp)) {
      delete state.nonConfOverrides[eventId];
    } else {
      state.nonConfOverrides[eventId] = { opponentId: String(opponentId) };
    }
    activeCache = { key: null, games: null, schedules: null };
    invalidatePolls();
    save();
    renderSeason();
    toast("Opponent set to " + teamName(opponentId));
  }

  /* ------------------------------------------------------------------ */
  /* Team panel                                                          */
  /* ------------------------------------------------------------------ */
  async function renderTeam() {
    if (!state.teamId) return;
    const t = team(state.teamId) || {};
    const boost = (await computeBoost()) || { offense: 0, defense: 0, overall: 0 };
    const eff = (await effectiveTeam(state.teamId)) || t;
    const rec = userRecord();
    const conf = userConfRecord();
    const owned = ownedCatalogPlayers();
    const spent = owned.reduce((s, p) => s + CFBRosterEngine.costForOvr(p.ovr), 0);
    const rank = userRank();

    $("#teamHeader").innerHTML =
      '<div class="team-hero"><img src="' + esc(t.logo || logoFor(state.teamId)) + '" alt="" />' +
      "<div><div class=\"hero-name\">" + esc(t.name) + (rank ? ' <span class="rank-badge">#' + rank + "</span>" : "") + "</div>" +
      '<div class="hero-sub">' + esc(t.conference) + " · " + esc(recStr(rec.w, rec.l)) + " (" + esc(conf.w + "–" + conf.l) + ")</div>" +
      '<div class="rating-row">' +
      '<div class="rating"><strong>' + Math.round(eff.overall) + "</strong><span>Overall</span></div>" +
      '<div class="rating"><strong>' + Math.round(eff.offense) + "</strong><span>Offense" + (boost.offense > 0 ? ' <span class="boost">+' + boost.offense + "</span>" : "") + "</span></div>" +
      '<div class="rating"><strong>' + Math.round(eff.defense) + "</strong><span>Defense" + (boost.defense > 0 ? ' <span class="boost">+' + boost.defense + "</span>" : "") + "</span></div>" +
      "</div></div></div>";

    const roster = await effectiveRoster(state.teamId);
    const groups = [];
    if (roster && roster.depth) {
      for (const pos of POS_ORDER) {
        const idxs = (roster.depth[pos] || []).slice(0, 5);
        if (!idxs.length) continue;
        const rows = idxs.map((idx, i) => {
          const p = roster.players[idx];
          if (!p) return "";
          const ovr = p.ovr != null ? Number(p.ovr) : null;
          const cls = ovr == null ? "" : ovr >= 90 ? " elite" : ovr >= 82 ? " great" : "";
          return (
            '<li class="depth-item' + (i === 0 ? " is-starter" : "") + '">' +
            '<span class="depth-slot">' + (i === 0 ? "1st" : i + 1 + "") + "</span>" +
            '<span class="jersey">#' + esc(p.j || "—") + "</span>" +
            '<span class="pname">' + esc(p.n) + (p.src === "alltime" ? ' <span class="at-tag">AT</span>' : "") + "</span>" +
            '<span class="depth-meta"><span class="ovr-pill' + cls + '">' + (ovr == null ? "—" : ovr) + "</span></span></li>"
          );
        }).join("");
        groups.push(
          '<div class="pos-group"><div class="pos-head"><span>' + esc(POS_LABEL[pos] || pos) + "</span>" +
          "<span>" + (roster.depth[pos] || []).length + "</span></div>" +
          '<ul class="depth-list">' + rows + "</ul></div>"
        );
      }
    }
    $("#depthSection").innerHTML =
      '<div class="section-head"><h2>Depth chart</h2><span class="card-sub">Best OVR starts</span></div>' +
      '<div class="pos-grid">' + (groups.join("") || '<div class="empty">Roster unavailable.</div>') + "</div>";

    $("#purchasesSection").innerHTML =
      '<div class="section-head"><h2>Shop players</h2><span class="card-sub">' + owned.length + " signed · " + spent + " coins spent</span></div>" +
      '<div class="card">' +
      (owned.length
        ? '<div class="stack">' + owned
            .slice()
            .sort((a, b) => b.ovr - a.ovr)
            .map((p) => {
              const bucket = CFBRosterEngine.depthBucket(p.p);
              const starter = roster ? CFBRosterEngine.starterAt(roster, bucket) : null;
              const starting = starter && String(starter.catalogId || "") === String(p.id);
              return '<div class="row-between"><div class="row">' +
                '<span class="ovr-pill' + (p.ovr >= 90 ? " elite" : p.ovr >= 82 ? " great" : "") + '">' + p.ovr + "</span>" +
                "<div><div style=\"font-weight:600\">" + esc(p.n) + "</div>" +
                '<div class="small muted">' + esc(bucket) + " · " + esc(p.school) + "</div></div></div>" +
                '<span class="small ' + (starting ? "win" : "muted") + '">' + (starting ? "Starting" : "Backup") + "</span></div>";
            }).join("") + "</div>"
        : '<p class="muted small">No shop players yet. Coins carry across seasons, so bank them or buy a legend now.</p>') +
      '<div class="mt-12"><button type="button" class="btn btn-gold btn-block" data-act="open-shop">Open the All-Time Shop · ' + (state.coins || 0) + " coins</button></div>" +
      "</div>";
  }

  /* ------------------------------------------------------------------ */
  /* League panel                                                        */
  /* ------------------------------------------------------------------ */
  function renderLeague() {
    $$("#leagueSeg .seg-btn").forEach((b) => b.classList.toggle("active", b.dataset.sub === leagueSub));
    if (!leagueConf) leagueConf = (team(state.teamId) || {}).conferenceId || DATA.conferences[0].id;
    if (leagueSub === "poll") {
      const ranked = rankedPoll();
      const rows = ranked.slice(0, 25).map((r) => {
        const t = team(r.id) || {};
        const rec = r.rec || { w: 0, l: 0 };
        const conf = CFBSim.conferenceRecord(resultsList(), r.id, DATA.teams);
        return (
          '<tr class="' + (String(r.id) === String(state.teamId) ? "mine" : "") + '">' +
          '<td class="num">' + r.rank + "</td>" +
          '<td><div class="team-cell"><img src="' + esc(logoFor(r.id)) + '" alt="" /><span>' + esc(t.shortName || t.name) + "</span></div></td>" +
          '<td class="num">' + recStr(rec.w, rec.l) + "</td>" +
          '<td class="num">' + esc(conf.w + "–" + conf.l) + "</td>" +
          '<td class="num">' + (r.sos ? r.sos.toFixed(1) : "—") + "</td>" +
          '<td class="num">' + signed(r.avgMargin) + "</td></tr>"
        );
      }).join("");
      $("#leagueBody").innerHTML =
        '<div class="table-wrap"><table class="table"><thead><tr>' +
        "<th>#</th><th>Team</th><th>Rec</th><th>Conf</th><th>SOS</th><th>Margin</th></tr></thead>" +
        "<tbody>" + rows + "</tbody></table></div>" +
        '<p class="small muted">Sim poll: résumé first. Wins and quality wins drive it, extra losses are taxed, and brand only nudges.</p>';
      return;
    }
    const conf = DATA.conferences.find((c) => String(c.id) === String(leagueConf)) || DATA.conferences[0];
    const standings = CFBSim.conferenceStandings(conf.id, DATA.fbsTeamIds, DATA.teams, resultsList());
    const rows = standings.map((row, i) => {
      const r = row.rec;
      const diff = (r.pf || 0) - (r.pa || 0);
      return (
        '<tr class="' + (String(row.team.id) === String(state.teamId) ? "mine" : "") + '">' +
        '<td class="num">' + (i + 1) + "</td>" +
        '<td><div class="team-cell"><img src="' + esc(row.team.logo || logoFor(row.team.id)) + '" alt="" /><span>' + esc(row.team.shortName || row.team.name) + "</span></div></td>" +
        '<td class="num">' + esc(row.conf.w + "–" + row.conf.l) + "</td>" +
        '<td class="num">' + esc(r.w + "–" + r.l) + "</td>" +
        '<td class="num">' + (r.pf || 0) + "</td>" +
        '<td class="num">' + (r.pa || 0) + "</td>" +
        '<td class="num">' + (diff > 0 ? "+" : "") + diff + "</td></tr>"
      );
    }).join("");
    $("#leagueBody").innerHTML =
      '<div class="filters" style="padding:0 0 8px"><select id="leagueConfSelect">' +
      DATA.conferences.map((c) => '<option value="' + esc(c.id) + '"' + (String(c.id) === String(conf.id) ? " selected" : "") + ">" + esc(c.name) + "</option>").join("") +
      "</select></div>" +
      '<div class="table-wrap"><table class="table"><thead><tr>' +
      "<th>#</th><th>Team</th><th>Conf</th><th>Overall</th><th>PF</th><th>PA</th><th>Diff</th></tr></thead>" +
      "<tbody>" + (rows || '<tr><td colspan="7" class="empty">No teams.</td></tr>') + "</tbody></table></div>";
    const sel = $("#leagueConfSelect");
    if (sel) sel.addEventListener("change", () => { leagueConf = sel.value; renderLeague(); });
  }

  /* ------------------------------------------------------------------ */
  /* Stats panel                                                         */
  /* ------------------------------------------------------------------ */
  function leaderTable(rows, kind) {
    const head = kind === "pass"
      ? ["#", "Player", "Team", "Yds", "TD", "Cmp%"]
      : kind === "rush"
        ? ["#", "Player", "Team", "Yds", "TD", "Avg"]
        : ["#", "Player", "Team", "Rec", "Yds", "TD"];
    const body = rows.map((p, i) => {
      const cells = kind === "pass"
        ? [p.yds, p.td, (p.att ? ((p.comp / p.att) * 100).toFixed(1) : "—")]
        : kind === "rush"
          ? [p.yds, p.td, (p.att ? (p.yds / p.att).toFixed(1) : "—")]
          : [p.rec, p.yds, p.td];
      return (
        "<tr><td class=\"num\">" + (i + 1) + "</td>" +
        '<td><div style="font-weight:600">' + esc(p.name) + '</div><div class="small muted">' + esc(p.class || "") + "</div></td>" +
        "<td>" + esc(teamName(p.teamId)) + "</td>" +
        cells.map((c) => '<td class="num">' + c + "</td>").join("") + "</tr>"
      );
    }).join("");
    return '<div class="table-wrap"><table class="table"><thead><tr>' +
      head.map((h) => "<th>" + h + "</th>").join("") + "</tr></thead><tbody>" + body + "</tbody></table></div>";
  }

  function renderStats() {
    $$("#statsSeg .seg-btn").forEach((b) => b.classList.toggle("active", b.dataset.sub === statsSub));
    const results = resultsList();
    if (statsSub === "team") {
      const tot = CFBSim.teamSeasonTotals(results, state.teamId);
      const stats = CFBSim.accumulateSeasonStats(results, [state.teamId]);
      const leaders = stats.teamLeaders(state.teamId);
      const tiles = [
        ["Points/game", tot.ppg.toFixed(1)],
        ["Allowed/game", tot.papg.toFixed(1)],
        ["Yards/game", tot.ypg.toFixed(0)],
        ["Allowed/game", tot.ypaAllowed.toFixed(0)],
        ["Pass ypg", tot.passYpg.toFixed(0)],
        ["Rush ypg", tot.rushYpg.toFixed(0)],
        ["Turnover diff", (tot.takeaways - tot.turnovers > 0 ? "+" : "") + (tot.takeaways - tot.turnovers)],
        ["3rd down", tot.thirdPct ? (tot.thirdPct * 100).toFixed(0) + "%" : "—"],
      ];
      const pass = leaders.passing[0];
      const rush = leaders.rushing[0];
      const rec = leaders.receiving[0];
      $("#statsBody").innerHTML =
        '<div class="stat-grid">' + tiles.map(([k, v]) =>
          '<div class="stat-tile"><strong>' + v + "</strong><span>" + k + "</span></div>").join("") + "</div>" +
        '<div class="card mt-12"><div class="card-head"><span class="card-title">Season leaders</span>' +
        '<span class="card-sub">' + tot.gp + " games</span></div>" +
        '<div class="leaders">' +
        '<div class="leader-block"><div class="eyebrow">Passing</div>' + (pass
          ? '<div class="leader-row"><div class="who"><b>' + esc(pass.name) + "</b><span>" + pass.comp + "/" + pass.att + " · " + pass.td + " TD</span></div><div class=\"stat\">" + pass.yds + '<span>yards</span></div></div>'
          : '<div class="empty">No passes yet.</div>') + "</div>" +
        '<div class="leader-block"><div class="eyebrow">Rushing</div>' + (rush
          ? '<div class="leader-row"><div class="who"><b>' + esc(rush.name) + "</b><span>" + rush.att + " att · " + rush.td + " TD</span></div><div class=\"stat\">" + rush.yds + '<span>yards</span></div></div>'
          : '<div class="empty">No rushes yet.</div>') + "</div>" +
        '<div class="leader-block"><div class="eyebrow">Receiving</div>' + (rec
          ? '<div class="leader-row"><div class="who"><b>' + esc(rec.name) + "</b><span>" + rec.rec + " rec · " + rec.td + " TD</span></div><div class=\"stat\">" + rec.yds + '<span>yards</span></div></div>'
          : '<div class="empty">No catches yet.</div>') + "</div>" +
        "</div></div>";
      return;
    }
    if (statsSub === "fbs") {
      if (!results.length) {
        $("#statsBody").innerHTML = '<div class="empty">Sim a week to build the FBS leaderboard.</div>';
        return;
      }
      const stats = CFBSim.accumulateSeasonStats(results);
      $("#statsBody").innerHTML =
        '<div class="section-head"><h2>Passing</h2><span class="card-sub">Top 15</span></div>' +
        leaderTable(stats.leaders.passing.slice(0, 15), "pass") +
        '<div class="section-head mt-16"><h2>Rushing</h2><span class="card-sub">Top 15</span></div>' +
        leaderTable(stats.leaders.rushing.slice(0, 15), "rush") +
        '<div class="section-head mt-16"><h2>Receiving</h2><span class="card-sub">Top 15</span></div>' +
        leaderTable(stats.leaders.receiving.slice(0, 15), "rec");
      return;
    }
    // Team units
    const rows = fbsTeams().map((t) => {
      const tot = CFBSim.teamSeasonTotals(results, t.id);
      return { t, tot };
    }).filter((r) => r.tot.gp > 0);
    if (!rows.length) {
      $("#statsBody").innerHTML = '<div class="empty">Sim a week to see team units.</div>';
      return;
    }
    rows.sort((a, b) => b.tot.ppg - a.tot.ppg);
    const off = rows.slice(0, 20);
    const def = rows.slice().sort((a, b) => a.tot.papg - b.tot.papg).slice(0, 20);
    const unitTable = (list, valueKey, label) =>
      '<div class="table-wrap"><table class="table"><thead><tr><th>#</th><th>Team</th><th>' + label + "</th><th>YPG</th></tr></thead><tbody>" +
      list.map((r, i) =>
        '<tr class="' + (String(r.t.id) === String(state.teamId) ? "mine" : "") + '">' +
        '<td class="num">' + (i + 1) + "</td>" +
        '<td><div class="team-cell"><img src="' + esc(r.t.logo || logoFor(r.t.id)) + '" alt="" /><span>' + esc(r.t.shortName) + "</span></div></td>" +
        '<td class="num">' + r.tot[valueKey].toFixed(1) + "</td>" +
        '<td class="num">' + (valueKey === "ppg" ? r.tot.ypg : r.tot.ypaAllowed).toFixed(0) + "</td></tr>"
      ).join("") + "</tbody></table></div>";
    $("#statsBody").innerHTML =
      '<div class="section-head"><h2>Best offenses</h2><span class="card-sub">Points per game</span></div>' +
      unitTable(off, "ppg", "PPG") +
      '<div class="section-head mt-16"><h2>Best defenses</h2><span class="card-sub">Points allowed</span></div>' +
      unitTable(def, "papg", "PAPG");
  }

  /* ------------------------------------------------------------------ */
  /* Postseason panel                                                    */
  /* ------------------------------------------------------------------ */
  function bracketTeamRow(game, side, seeds) {
    const id = side === "home" ? game.homeId : game.awayId;
    const box = state.results[game.eventId];
    if (!id) return '<div class="bracket-team tbd"><span></span><span></span><span>TBD</span><span></span></div>';
    const seed = seeds && seeds[id] ? seeds[id] : null;
    const score = box ? (side === "home" ? box.homeScore : box.awayScore) : null;
    const won = box && CFBSim.winnerId(box) === id;
    return (
      '<div class="bracket-team' + (won ? " winner" : "") + '">' +
      '<span class="seed">' + (seed ? "#" + seed : "") + "</span>" +
      '<img src="' + esc(logoFor(id)) + '" alt="" />' +
      "<span>" + esc(teamName(id)) + "</span>" +
      '<span class="score">' + (score == null ? "" : score) + "</span></div>"
    );
  }

  function renderPostseason() {
    if (!state.postseason || !state.postseason.field) {
      const ranked = rankedPoll();
      const champs = conferenceChamps();
      let field = [];
      try {
        field = CFBSim.selectCfpField(ranked, DATA.teams, champs);
      } catch (e) { field = []; }
      const bySeed = {};
      field.forEach((f) => { bySeed[f.seed] = f; });
      const chips = field.map((f) =>
        '<div class="field-chip' + (String(f.teamId) === String(state.teamId) ? " is-mine" : "") + '">' +
        '<span class="seed">' + f.seed + "</span>" +
        '<img src="' + esc(logoFor(f.teamId)) + '" alt="" />' +
        "<span>" + esc(teamName(f.teamId)) + "</span></div>").join("");
      $("#postseasonBody").innerHTML =
        '<div class="card"><div class="card-head"><span class="card-title">CFP picture</span>' +
        '<span class="card-sub">' + (state.phase === "regular" ? "Projection" : "Locked") + "</span></div>" +
        (chips ? '<div class="field-grid">' + chips + "</div>" : '<div class="empty">No field yet — sim some games.</div>') +
        '<p class="small muted mt-12">Seeds 1–4 are the four highest-ranked conference champions and get byes. The other eight play in the first round, with the higher seed hosting.</p></div>' +
        '<div class="card"><div class="card-head"><span class="card-title">Postseason format</span></div>' +
        '<p class="small muted">12-team CFP · 5 auto bids (ACC, Big Ten, Big 12, SEC champions + best Group of Six team) · 7 at-large. Everyone else with six wins goes bowling — 42 bowls with real conference tie-ins.</p>' +
        '<div class="mt-12"><button type="button" class="btn btn-primary" data-act="advance">' +
        (state.phase === "regular" ? (state.currentWeek > maxWeek() ? "Start postseason" : "Sim Week " + state.currentWeek) : "Sim " + esc((ROUND_LABEL[state.phase] || "").toLowerCase())) +
        "</button></div></div>";
      return;
    }
    const pkg = state.postseason.pkg;
    const seeds = {};
    (state.postseason.field || []).forEach((f) => { seeds[f.teamId] = f.seed; });
    const games = postseasonGames();
    const cols = ROUND_ORDER.map((round) => {
      const list = games.filter((g) => g.round === round);
      if (!list.length) {
        return '<div class="bracket-col"><div class="bracket-round">' + esc(ROUND_LABEL[round]) + "</div>" +
          '<div class="bracket-game"><div class="bracket-team tbd"><span></span><span></span><span>TBD</span><span></span></div>' +
          '<div class="bracket-team tbd"><span></span><span></span><span>TBD</span><span></span></div></div></div>';
      }
      return '<div class="bracket-col"><div class="bracket-round">' + esc(ROUND_LABEL[round]) + "</div>" +
        list.map((g) =>
          '<div class="bracket-game' + (isUserGame(g) ? " is-mine" : "") + '">' +
          '<div class="bracket-bowl">' + esc(g.bowl || g.label || "") + "</div>" +
          bracketTeamRow(g, "home", seeds) + bracketTeamRow(g, "away", seeds) + "</div>"
        ).join("") + "</div>";
    }).join("");

    const champion = (() => {
      const champGame = games.find((g) => g.round === "cfp-championship" && state.results[g.eventId]);
      if (!champGame) return null;
      return CFBSim.winnerId(state.results[champGame.eventId]);
    })();

    const fieldChips = (state.postseason.field || []).map((f) =>
      '<div class="field-chip' + (String(f.teamId) === String(state.teamId) ? " is-mine" : "") + '">' +
      '<span class="seed">' + f.seed + "</span>" +
      '<img src="' + esc(logoFor(f.teamId)) + '" alt="" />' +
      "<span>" + esc(teamName(f.teamId)) + "</span></div>").join("");

    const bowls = games.filter((g) => g.round === "bowl");
    const myBowl = bowls.filter((g) => isUserGame(g));
    const otherBowls = bowls.filter((g) => !isUserGame(g));
    const bowlCard = (g) => {
      const box = state.results[g.eventId];
      const w = box ? CFBSim.winnerId(box) : null;
      const line = (id, side) => {
        const score = box ? (side === "home" ? box.homeScore : box.awayScore) : null;
        return '<div class="bowl-line ' + (w && String(w) === String(id) ? "winner" : box ? "loser" : "") + '">' +
          '<span class="team"><img src="' + esc(logoFor(id)) + '" alt="" />' + esc(teamName(id)) + "</span>" +
          '<span class="sc">' + (score == null ? "" : score) + "</span></div>";
      };
      return '<div class="bowl-card"><div class="bowl-name">' + esc(g.bowl || g.label) + "</div>" +
        line(g.homeId, "home") + line(g.awayId, "away") + "</div>";
    };

    $("#postseasonBody").innerHTML =
      (champion
        ? '<div class="recap"><div class="recap-head"><img src="' + esc(logoFor(champion)) + '" alt="" />' +
          '<div><div class="recap-title">' + esc(teamFull(champion)) + "</div>" +
          '<div class="recap-sub">' + esc(String(state.seasonYear)) + " national champion</div></div></div></div>"
        : "") +
      '<div class="section-head"><h2>CFP field</h2><span class="card-sub">Seeds 1–4 get byes</span></div>' +
      '<div class="card"><div class="field-grid">' + fieldChips + "</div></div>" +
      '<div class="section-head"><h2>Bracket</h2><span class="card-sub">' + esc(phaseTitle()) + "</span></div>" +
      '<div class="bracket">' + cols + "</div>" +
      (myBowl.length ? '<div class="section-head"><h2>Your bowl</h2></div><div class="bowl-grid">' + myBowl.map(bowlCard).join("") + "</div>" : "") +
      '<div class="section-head"><h2>Bowls</h2><span class="card-sub">' + bowls.length + " games</span></div>" +
      '<div class="bowl-grid">' + (otherBowls.length ? otherBowls.map(bowlCard).join("") : '<div class="empty">No bowl games yet.</div>') + "</div>" +
      (pkg && pkg.bowlsLeftOut && pkg.bowlsLeftOut.length
        ? '<p class="small muted">' + pkg.bowlsLeftOut.length + " bowl-eligible teams did not get a slot.</p>"
        : "");
  }

  /* ------------------------------------------------------------------ */
  /* Box score modal                                                     */
  /* ------------------------------------------------------------------ */
  function openBoxModal(eventId) {
    const box = state.results[eventId];
    if (!box) return;
    const home = team(box.homeId) || stubTeam(box.homeId, "Home");
    const away = team(box.awayId) || stubTeam(box.awayId, "Away");
    const hs = box.homeStats || {};
    const as = box.awayStats || {};
    const qh = hs.quarters || null;
    const qa = as.quarters || null;
    const qRows = qh && qa
      ? "<tr><td>" + esc(away.abbreviation || away.shortName) + "</td>" +
        qa.map((q) => "<td>" + q + "</td>").join("") +
        (box.ot ? "<td>" + Math.max(0, box.awayScore - qa.reduce((a, b) => a + b, 0)) + "</td>" : "") +
        "<td><b>" + box.awayScore + "</b></td></tr>" +
        "<tr><td>" + esc(home.abbreviation || home.shortName) + "</td>" +
        qh.map((q) => "<td>" + q + "</td>").join("") +
        (box.ot ? "<td>" + Math.max(0, box.homeScore - qh.reduce((a, b) => a + b, 0)) + "</td>" : "") +
        "<td><b>" + box.homeScore + "</b></td></tr>"
      : "";
    const statRow = (label, a, b) =>
      '<tr><td class="num">' + a + '</td><td style="text-align:center">' + label + '</td><td class="num">' + b + "</td></tr>";
    const leaders = (L) => {
      if (!L) return "";
      const p = L.passing || {};
      const rush = (L.rushing || [])[0] || {};
      const rec = (L.receiving || [])[0] || {};
      return '<div class="leader-line"><strong>Pass</strong>' + esc(p.name || "—") + " " + (p.comp || 0) + "/" + (p.att || 0) + ", " + (p.yds || 0) + " yds, " + (p.td || 0) + " TD</div>" +
        (rush.name ? '<div class="leader-line"><strong>Rush</strong>' + esc(rush.name) + " " + rush.att + " att, " + rush.yds + " yds, " + rush.td + " TD</div>" : "") +
        (rec.name ? '<div class="leader-line"><strong>Rec</strong>' + esc(rec.name) + " " + rec.rec + " rec, " + rec.yds + " yds, " + rec.td + " TD</div>" : "");
    };
    $("#modalTitle").textContent = (box.bowl || box.label || "Week " + box.week) + (box.ot ? " · OT" : "");
    $("#modalBody").innerHTML =
      '<div class="scoreline">' +
      '<div class="score-team"><img src="' + esc(away.logo || logoFor(box.awayId)) + '" alt="" />' +
      '<span class="abbr">' + esc(away.abbreviation || away.shortName) + "</span>" +
      '<span class="pts">' + box.awayScore + "</span></div>" +
      '<div class="score-mid"><strong>FINAL' + (box.ot ? " · OT" : "") + "</strong>" + esc(box.neutralSite ? "Neutral site" : "") + "</div>" +
      '<div class="score-team"><img src="' + esc(home.logo || logoFor(box.homeId)) + '" alt="" />' +
      '<span class="abbr">' + esc(home.abbreviation || home.shortName) + "</span>" +
      '<span class="pts">' + box.homeScore + "</span></div></div>" +
      (qRows
        ? '<table class="quarters"><thead><tr><th>Team</th><th>1</th><th>2</th><th>3</th><th>4</th>' + (box.ot ? "<th>OT</th>" : "") + "<th>T</th></tr></thead><tbody>" + qRows + "</tbody></table>"
        : "") +
      '<div class="box-cols"><div>' +
      '<table class="box-table"><thead><tr><th class="num">' + esc(away.abbreviation || away.shortName) +
      '</th><th></th><th class="num">' + esc(home.abbreviation || home.shortName) + "</th></tr></thead><tbody>" +
      statRow("Total yards", as.totalYds, hs.totalYds) +
      statRow("Passing", as.passYds, hs.passYds) +
      statRow("Rushing", as.rushYds, hs.rushYds) +
      statRow("First downs", as.firstDowns, hs.firstDowns) +
      statRow("Turnovers", as.turnovers, hs.turnovers) +
      statRow("3rd down", (as.thirdDownConv || 0) + "/" + (as.thirdDownAtt || 0), (hs.thirdDownConv || 0) + "/" + (hs.thirdDownAtt || 0)) +
      statRow("Possession", esc(as.timeOfPoss || "—"), esc(hs.timeOfPoss || "—")) +
      "</tbody></table></div>" +
      '<div><div class="eyebrow">' + esc(away.shortName || away.name) + "</div>" + leaders(box.awayLeaders) +
      '<div class="eyebrow mt-12">' + esc(home.shortName || home.name) + "</div>" + leaders(box.homeLeaders) + "</div></div>";
    $("#modal").hidden = false;
  }

  /* ------------------------------------------------------------------ */
  /* Team picker                                                         */
  /* ------------------------------------------------------------------ */
  function renderPicker() {
    const q = ($("#teamSearch") && $("#teamSearch").value || "").trim().toLowerCase();
    const conf = $("#confFilter") ? $("#confFilter").value : "";
    const grid = $("#teamGrid");
    if (!$("#confFilter").options.length || $("#confFilter").options.length === 1) {
      const opts = ['<option value="">All conferences</option>'];
      for (const c of DATA.conferences) opts.push('<option value="' + esc(c.id) + '">' + esc(c.name) + "</option>");
      $("#confFilter").innerHTML = opts.join("");
      if (conf) $("#confFilter").value = conf;
    }
    const list = fbsTeams()
      .filter((t) => (!conf || String(t.conferenceId) === String(conf)))
      .filter((t) => (!q || String(t.name).toLowerCase().includes(q) || String(t.shortName || "").toLowerCase().includes(q)))
      .sort((a, b) => (a.apRank || 99) - (b.apRank || 99) || String(a.name).localeCompare(String(b.name)));
    grid.innerHTML = list.map((t) =>
      '<button type="button" class="team-card" data-team="' + esc(t.id) + '">' +
      (t.apRank ? '<span class="rank-pill">#' + t.apRank + "</span>" : "") +
      '<img src="' + esc(t.logo || logoFor(t.id)) + '" alt="" loading="lazy" />' +
      '<span class="name">' + esc(t.shortName || t.name) + "</span>" +
      '<span class="meta">' + esc(t.conference || "") + " · " + Math.round(t.overall || 0) + " OVR</span>" +
      "</button>").join("");
  }

  /* ------------------------------------------------------------------ */
  /* Shop                                                                */
  /* ------------------------------------------------------------------ */
  function shopUpgradeInfo(player) {
    const bucket = CFBRosterEngine.depthBucket(player.p);
    const roster = state.teamId ? rosterData.get(String(state.teamId)) : null;
    if (!roster) return { bucket, delta: null };
    const merged = CFBRosterEngine.applyOwnedPlayers(roster, ownedCatalogPlayers());
    const starter = CFBRosterEngine.starterAt(merged, bucket);
    const cur = starter && starter.ovr != null ? Number(starter.ovr) : null;
    return { bucket, delta: cur == null ? null : Number(player.ovr) - cur, current: cur };
  }

  async function showShop() {
    if (state.teamId && !rosterData.has(String(state.teamId))) await loadRoster(state.teamId);
    if (!shopFilter.seen) {
      // New shoppers should see players they can actually sign, not a wall of 99s.
      shopFilter.seen = true;
      shopFilter.afford = (state.coins || 0) < 900;
    }
    showView("shop");
    $("#shopCoinBalance").textContent = String(state.coins || 0);
    $("#shopEyebrow").textContent = state.phase === "complete" ? "Between seasons" : "All-Time Shop";
    $("#shopMeta").textContent = state.teamId
      ? state.ownedPlayerIds.length + " signed · purchases are permanent"
      : "Pick a team to start signing players";
    const posChips = ['<button type="button" class="chip' + (!shopFilter.pos ? " active" : "") + '" data-pos="">All</button>'];
    for (const p of POS_ORDER) {
      posChips.push('<button type="button" class="chip' + (shopFilter.pos === p ? " active" : "") + '" data-pos="' + p + '">' + p + "</button>");
    }
    posChips.push('<button type="button" class="chip' + (shopFilter.afford ? " active" : "") + '" data-afford="1">Can afford</button>');
    $("#shopPosChips").innerHTML = posChips.join("");
    if (!$("#shopTeamFilter").options.length || $("#shopTeamFilter").options.length === 1) {
      const teams = Object.values(ALLTIME.teams || {}).sort((a, b) => String(a.name).localeCompare(String(b.name)));
      $("#shopTeamFilter").innerHTML = '<option value="">All schools</option>' +
        teams.map((t) => '<option value="' + esc(t.id) + '">' + esc(t.name) + "</option>").join("");
    }
    renderShopGrid();
  }

  function renderShopGrid() {
    if (!ALLTIME) return;
    const q = ($("#shopSearch") && $("#shopSearch").value || "").trim().toLowerCase();
    const teamId = $("#shopTeamFilter") ? $("#shopTeamFilter").value : "";
    const sort = $("#shopSort") ? $("#shopSort").value : "ovr";
    const owned = new Set((state.ownedPlayerIds || []).map(String));
    const coins = state.coins || 0;
    let list = ALLTIME.players.filter((p) => {
      if (shopFilter.pos && CFBRosterEngine.depthBucket(p.p) !== shopFilter.pos) return false;
      if (teamId && String(p.schoolId) !== String(teamId)) return false;
      if (q && !String(p.n).toLowerCase().includes(q)) return false;
      return true;
    });
    list = list.map((p) => {
      const info = shopUpgradeInfo(p);
      return { p, cost: CFBRosterEngine.costForOvr(p.ovr), info, owned: owned.has(String(p.id)) };
    });
    if (shopFilter.afford) list = list.filter((row) => row.cost <= coins);
    if (sort === "cost") list.sort((a, b) => a.cost - b.cost);
    else if (sort === "name") list.sort((a, b) => String(a.p.n).localeCompare(String(b.p.n)));
    else if (sort === "upgrade") {
      // Weight by position so a punter upgrade cannot outrank a quarterback one.
      const weight = { QB: 1.6, WR: 1.05, OL: 1.0, DL: 1.0, LB: 1.0, DB: 1.0, RB: 0.95, TE: 0.9, K: 0.35, P: 0.35 };
      const score = (row) => (row.info.delta > 0 ? row.info.delta * (weight[row.info.bucket] || 1) : -99);
      list.sort((a, b) => score(b) - score(a) || b.p.ovr - a.p.ovr);
    }
    else list.sort((a, b) => b.p.ovr - a.p.ovr || a.cost - b.cost);
    const total = list.length;
    const shown = list.slice(0, shopFilter.limit);
    $("#shopMeta").textContent = state.teamId
      ? state.ownedPlayerIds.length + " signed · " +
        (total > shown.length ? shown.length + " of " + total + " players" : total + " players") +
        " · purchases are permanent"
      : "Pick a team to start signing players";
    list = shown;
    $("#shopGrid").innerHTML = list.map(({ p, cost, info, owned: isOwned }) => {
      const cls = isOwned ? " is-owned" : info.delta > 0 ? " is-upgrade" : "";
      const ovrCls = p.ovr >= 95 ? " elite" : p.ovr >= 88 ? " great" : "";
      return (
        '<div class="shop-card' + cls + '">' +
        '<div class="shop-top-line"><div><div class="shop-name">' + esc(p.n) + "</div>" +
        '<div class="shop-meta">' + esc(p.p) + " · " + esc(p.school) + "</div></div>" +
        '<span class="ovr-pill' + ovrCls + '">' + p.ovr + "</span></div>" +
        '<div class="shop-bottom">' +
        '<div><div class="shop-cost">' + cost + " coins</div>" +
        (info.delta > 0
          ? '<div class="shop-upgrade">+' + info.delta + " OVR vs starter</div>"
          : isOwned ? '<div class="small muted">Signed</div>' : '<div class="small muted">No upgrade</div>') +
        "</div>" +
        (isOwned
          ? '<span class="tag tag--at">Owned</span>'
          : '<button type="button" class="btn btn-sm ' + (coins >= cost ? "btn-primary" : "") + '" data-buy="' + esc(p.id) + '"' + (coins >= cost ? "" : " disabled") + ">" +
            (coins >= cost ? "Sign" : "Need " + (cost - coins)) + "</button>") +
        "</div></div>"
      );
    }).join("") ||
      (!total && shopFilter.afford
        ? '<div class="empty" style="text-align:center">Nothing in your price range — you have ' + coins + " coins.<br>" +
          '<button type="button" class="btn btn-sm mt-12" data-act="shop-all">Show every player</button></div>'
        : '<div class="empty">No players match that filter.</div>');
    if (total > list.length) {
      $("#shopGrid").innerHTML += '<div class="shop-more"><button type="button" class="btn" data-act="shop-more">Show ' +
        Math.min(60, total - list.length) + " more (" + (total - list.length) + " left)</button></div>";
    }
  }

  async function buyPlayer(id) {
    if (!ALLTIME) return;
    if (!state.teamId) { toast("Pick a team before signing players"); return; }
    const p = ALLTIME.players.find((x) => String(x.id) === String(id));
    if (!p) return;
    if ((state.ownedPlayerIds || []).map(String).includes(String(id))) { toast("Already signed"); return; }
    const cost = CFBRosterEngine.costForOvr(p.ovr);
    if ((state.coins || 0) < cost) { toast("Not enough coins — " + cost + " needed"); return; }
    const info = shopUpgradeInfo(p);
    state.coins -= cost;
    state.ownedPlayerIds = (state.ownedPlayerIds || []).concat([String(id)]);
    boostCache = { key: null, boost: null };
    save();
    await computeBoost();
    $("#shopCoinBalance").textContent = String(state.coins || 0);
    $("#shopMeta").textContent = state.ownedPlayerIds.length + " signed · purchases are permanent";
    renderShopGrid();
    renderTopbar();
    toast(
      "Signed " + p.n + " (" + p.ovr + " OVR) · " +
        (info.delta > 0 ? "new starter at " + info.bucket : "backup, no upgrade to your lineup")
    );
  }

  /* ------------------------------------------------------------------ */
  /* Leaderboard                                                         */
  /* ------------------------------------------------------------------ */
  async function showBoard() {
    showView("leaderboard");
    const mount = $("#leaderboardMount");
    mount.innerHTML = '<div class="lb-shell"><div class="empty">Loading the board…</div></div>';
    if (!boardCache.loaded) {
      try {
        const board = await CFBLeaderboard.fetchPublicBoard();
        boardCache.entries = board.entries || [];
        boardCache.updatedAt = board.updatedAt;
      } catch (e) {
        boardCache.entries = [];
      }
      boardCache.loaded = true;
    }
    renderBoard();
  }

  function renderBoard() {
    const merged = CFBLeaderboard.mergeBoards(boardCache.entries, CFBLeaderboard.loadLocalHof());
    const sorted = CFBLeaderboard.sortEntries(merged, boardCache.sort);
    const selected = sorted.find((e) => e.id === boardCache.selectedId) || sorted[0] || null;
    boardCache.selectedId = selected ? selected.id : null;
    const list = sorted.slice(0, 60).map((e, i) => {
      const rec = e.record || {};
      return (
        '<button type="button" class="lb-row' + (selected && selected.id === e.id ? " active" : "") + '" data-entry="' + esc(e.id) + '">' +
        '<span class="lb-rank">' + (i + 1) + "</span>" +
        '<span class="lb-team"><img src="' + esc(e.logo || logoFor(e.teamId)) + '" alt="" />' +
        "<span><strong>" + esc(e.teamName || teamName(e.teamId)) + "</strong>" +
        "<span>" + esc(e.year || "") + (e.coachName ? " · " + esc(e.coachName) : "") + "</span></span></span>" +
        '<span class="lb-rec">' + esc(recStr(rec.w || 0, rec.l || 0)) + (e.finalRank ? " · #" + e.finalRank : "") + "</span>" +
        '<span class="lb-score">' + (e.score || 0) + "</span></button>"
      );
    }).join("");
    $("#leaderboardMount").innerHTML =
      '<div class="lb-shell"><div class="lb-toolbar">' +
      '<select id="lbSort"><option value="score">Greatest seasons</option><option value="wins">Most wins</option>' +
      '<option value="rank">Best finish</option><option value="year">Newest</option><option value="ovr">Best roster</option></select>' +
      '<span class="small muted">' + sorted.length + " seasons · " + (boardCache.updatedAt ? "updated " + esc(fmtDate(boardCache.updatedAt)) : "local + public") + "</span></div>" +
      '<div class="lb-layout"><div class="lb-list">' + (list || '<div class="empty">No seasons submitted yet. Finish a season and be first.</div>') + "</div>" +
      '<div class="lb-detail">' + boardDetailHtml(selected) + "</div></div></div>";
    const sel = $("#lbSort");
    if (sel) {
      sel.value = boardCache.sort;
      sel.addEventListener("change", () => { boardCache.sort = sel.value; renderBoard(); });
    }
    $$("[data-entry]").forEach((el) => el.addEventListener("click", () => {
      boardCache.selectedId = el.dataset.entry;
      renderBoard();
    }));
  }

  function boardDetailHtml(e) {
    if (!e) return '<div class="empty">Select a season.</div>';
    const rec = e.record || {};
    const conf = e.confRecord || {};
    const sched = (e.schedule || []).slice(0, 16).map((g) =>
      '<div class="lb-sched-row"><span class="muted">' + esc(g.label || g.week) + "</span>" +
      "<span>" + (g.home === false ? "at " : "vs ") + esc(g.opp || "TBD") + "</span>" +
      '<span class="' + (g.result === "W" ? "win" : g.result === "L" ? "loss" : "muted") + '">' +
      esc((g.result || "") + " " + (g.score || "")) + "</span></div>").join("");
    const buys = (e.shopBuys || []).slice(0, 12).map((p) =>
      '<span class="tag">' + esc(p.name) + " · " + esc(p.pos) + " " + (p.ovr || "") + "</span>").join(" ");
    return (
      "<h3>" + esc(e.teamName || teamName(e.teamId)) + " " + esc(e.year || "") + "</h3>" +
      '<div class="small muted">' + esc(recStr(rec.w || 0, rec.l || 0)) + " · " + esc(conf.w != null ? conf.w + "–" + conf.l : "—") + " conf · " + esc(e.conference || "") + "</div>" +
      '<div class="row wrap mt-8"><span class="tag tag--gold">' + (e.score || 0) + " score</span>" +
      (e.finalRank ? '<span class="tag">Final #' + e.finalRank + "</span>" : "") +
      (e.teamOvr ? '<span class="tag">' + e.teamOvr + " OVR</span>" : "") +
      (e.coachName ? '<span class="tag">' + esc(e.coachName) + "</span>" : "") + "</div>" +
      '<p class="mt-8">' + esc(e.bowlResult || "—") + "</p>" +
      (e.summary ? '<p class="small muted">' + esc(e.summary) + "</p>" : "") +
      (buys ? '<h4>Shop players</h4><div class="row wrap">' + buys + "</div>" : "") +
      (sched ? "<h4>Season</h4>" + sched : "") +
      (e.source === "local" ? '<p class="small muted mt-8">Saved on this device · publish from the recap to join the public board.</p>' : "")
    );
  }

  async function buildLeaderboardEntry(coachName) {
    if (state.phase !== "complete" || !state.teamId) throw new Error("Finish the season first");
    const recap = currentSeasonRecap();
    const t = (await effectiveTeam(state.teamId)) || team(state.teamId);
    const roster = await effectiveRoster(state.teamId);
    const shopBuys = ownedCatalogPlayers().map((p) => ({
      id: p.id, name: p.n, pos: p.p, ovr: p.ovr, schoolId: p.schoolId || null,
    }));
    const fingerprint = CFBLeaderboard.simpleHash([
      state.teamId, state.seasonYear, recap.record.w, recap.record.l, recap.bowlResult,
      state.seasonSeed, (state.ownedPlayerIds || []).slice().sort().join(","),
    ].join("|"));
    const entry = {
      id: String(state.teamId) + "-" + state.seasonYear + "-" + fingerprint,
      fingerprint,
      submittedAt: new Date().toISOString(),
      coachName: (coachName || "").trim().slice(0, 40) || null,
      teamId: String(state.teamId),
      teamName: t.shortName || t.name,
      teamFullName: t.name,
      teamAbbr: t.abbreviation || null,
      logo: t.logo || logoFor(state.teamId),
      conference: t.conference || recap.conference || null,
      year: state.seasonYear,
      record: { w: recap.record.w, l: recap.record.l },
      confRecord: { w: recap.confRecord.w, l: recap.confRecord.l },
      finalRank: recap.finalRank || null,
      bowlResult: recap.bowlResult || null,
      summary: recap.summary || null,
      teamOvr: t.overall != null ? Number(t.overall) : null,
      offense: t.offense != null ? Number(t.offense) : null,
      defense: t.defense != null ? Number(t.defense) : null,
      shopBuys,
      keyPlayers: roster
        ? POS_ORDER.map((pos) => {
            const p = CFBRosterEngine.starterAt(roster, pos);
            return p ? { name: p.n, pos, ovr: p.ovr != null ? Number(p.ovr) : null } : null;
          }).filter(Boolean)
        : [],
      schedule: scheduleSnapshot(),
    };
    entry.score = CFBLeaderboard.greatnessScore(entry);
    const err = CFBLeaderboard.validateEntry(entry, DATA.fbsTeamIds.map(String));
    if (err) throw new Error(err);
    return entry;
  }

  function scheduleSnapshot() {
    const rows = [];
    for (const g of userSchedule()) {
      const res = state.results[g.eventId];
      let result = null;
      let score = null;
      if (res) {
        const mine = String(res.homeId) === String(state.teamId) ? res.homeScore : res.awayScore;
        const theirs = String(res.homeId) === String(state.teamId) ? res.awayScore : res.homeScore;
        result = mine > theirs ? "W" : "L";
        score = mine + "-" + theirs;
      }
      rows.push({
        week: g.week, label: "Wk " + g.week, oppId: g.opponentId,
        opp: teamName(g.opponentId), home: g.homeAway !== "away", result, score,
      });
    }
    for (const g of userPostseasonGames()) {
      const oppId = String(g.homeId) === String(state.teamId) ? g.awayId : g.homeId;
      const mine = String(g.homeId) === String(state.teamId) ? g.homeScore : g.awayScore;
      const theirs = String(g.homeId) === String(state.teamId) ? g.awayScore : g.homeScore;
      rows.push({
        week: g.week, label: g.bowl || g.label || "Postseason", oppId,
        opp: teamName(oppId), home: String(g.homeId) === String(state.teamId),
        result: mine > theirs ? "W" : "L", score: mine + "-" + theirs,
      });
    }
    return rows.slice(0, 24);
  }

  function openSubmitModal() {
    if (state.phase !== "complete") { toast("Finish the season first"); return; }
    $("#modalTitle").textContent = "Submit to the All-Time Board";
    $("#modalBody").innerHTML =
      '<p class="small muted">Saved on this device immediately. To publish it for everyone, confirm the GitHub issue that opens next — an Action merges it into the public board.</p>' +
      '<label class="eyebrow mt-12" for="lbCoach">Coach name (optional)</label>' +
      '<input class="search-field" id="lbCoach" maxlength="40" placeholder="e.g. Cole" style="width:100%;padding:10px 12px;border-radius:12px;background:var(--surface);border:1px solid var(--line);color:var(--ink)" />' +
      '<div class="recap-actions"><button type="button" class="btn btn-primary" id="btnSubmitEntry">Submit season</button></div>' +
      '<div id="submitStatus" class="small muted mt-8"></div>';
    $("#modal").hidden = false;
    $("#btnSubmitEntry").addEventListener("click", async () => {
      const status = $("#submitStatus");
      const coach = ($("#lbCoach") && $("#lbCoach").value) || "";
      try {
        status.textContent = "Building snapshot…";
        const entry = await buildLeaderboardEntry(coach);
        CFBLeaderboard.upsertLocal(entry);
        boardCache.loaded = false;
        const pack = CFBLeaderboard.buildIssueUrl(entry);
        status.textContent = "Saved locally. Opening GitHub…";
        if (pack.tooLong) {
          try { await navigator.clipboard.writeText(pack.body); } catch (_) { /* ignore */ }
          window.open("https://github.com/Coleslaw510/cfb-sim/issues/new?labels=leaderboard&title=" + encodeURIComponent(pack.title), "_blank", "noopener");
        } else {
          window.open(pack.url, "_blank", "noopener");
        }
        toast("Saved locally · finish the GitHub issue to publish");
      } catch (err) {
        console.error(err);
        status.textContent = err.message || "Submit failed";
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* Menu sheet                                                          */
  /* ------------------------------------------------------------------ */
  function openMenu() {
    const items = [
      { act: "open-shop", label: "All-Time Shop", sub: (state.coins || 0) + " coins" },
      { act: "open-board", label: "All-Time Board", sub: "" },
      { act: "how", label: "How it works", sub: "" },
      { act: "tab", tab: "team", label: "My roster", sub: "" },
    ];
    if (state.phase === "complete") items.push({ act: "submit-board", label: "Submit season", sub: "" });
    $("#sheetBody").innerHTML =
      '<div class="sheet-list">' +
      items.map((i) =>
        '<button type="button" class="sheet-item" data-act="' + i.act + '"' + (i.tab ? ' data-tab="' + i.tab + '"' : "") + ">" +
        esc(i.label) + '<span class="sub">' + esc(i.sub || "") + "</span></button>").join("") +
      '<div class="sheet-sep"></div>' +
      '<button type="button" class="sheet-item" data-act="change-team">Change team<span class="sub">keeps coins</span></button>' +
      '<button type="button" class="sheet-item danger" data-act="reset-season">Reset this season</button>' +
      '<button type="button" class="sheet-item danger" data-act="full-reset">Full reset</button>' +
      "</div>";
    $("#sheet").hidden = false;
  }

  function openHow() {
    $("#modalTitle").textContent = "How the sim works";
    $("#modalBody").innerHTML =
      '<div class="stack">' +
      '<p><b>Engine.</b> Every game is simulated drive by drive. Each possession rolls a touchdown, field goal, or turnover from the two teams’ offense and defense ratings, and the yards, first downs, time of possession, and box score all come from those drives — so the stat sheet matches the score.</p>' +
      '<p><b>Home field.</b> Worth about 2.4 points. Neutral-site games (rivalries, bowls, CFP) get none.</p>' +
      '<p><b>Poll.</b> The Top 25 is résumé-based: wins, quality wins, and schedule strength, with extra losses taxed so a 7–5 team cannot outrank a 10–2 team. Brand (preseason AP) is only a nudge.</p>' +
      '<p><b>Playoff.</b> 12 teams: the ACC, Big Ten, Big 12, and SEC champions plus the best Group of Six champion get auto bids, then seven at-large. The four highest-ranked conference champions are seeded 1–4 and get byes; seeds 5–8 host the first round.</p>' +
      '<p><b>Bowls.</b> Every other team with six wins goes to one of 42 bowls with real conference tie-ins. No same-conference matchups and no regular-season rematches.</p>' +
      '<p><b>Shop.</b> Coins are earned from season goals and carry across seasons. Bought players are permanent and always slot into the depth chart by OVR — the best player at each position starts, no matter when you bought them. Ratings boost scales with the actual lineup upgrade.</p>' +
      '<p><b>Saves.</b> Everything lives in this browser. Change team or reset any time from the menu.</p>' +
      "</div>";
    $("#modal").hidden = false;
  }

  /* ------------------------------------------------------------------ */
  /* Season lifecycle                                                    */
  /* ------------------------------------------------------------------ */
  function pickTeam(id) {
    const sameTeam = state.teamId && String(state.teamId) === String(id);
    if (!sameTeam) {
      state.teamId = String(id);
      state.results = {};
      state.phase = "regular";
      state.currentWeek = 1;
      state.postseason = null;
      state.nonConfOverrides = {};
      state.seasonSeed = (Date.now() % 1e9) ^ CFBSim.hashSeed(String(id));
      state.generatedSchedule = null;
      if (usesGeneratedSchedule()) ensureGeneratedSchedule();
    }
    activeCache = { key: null, games: null, schedules: null };
    invalidatePolls();
    boostCache = { key: null, boost: null };
    save();
    showSeason();
    renderTopbar();
    toast("You are coaching " + teamName(id));
  }

  function archiveSeason() {
    if (state.phase !== "complete" || !state.teamId) return null;
    if ((state.history || []).some((h) => Number(h.year) === Number(state.seasonYear) && String(h.teamId) === String(state.teamId))) {
      return state.history.find((h) => Number(h.year) === Number(state.seasonYear) && String(h.teamId) === String(state.teamId));
    }
    const recap = currentSeasonRecap();
    const entry = {
      year: state.seasonYear,
      teamId: state.teamId,
      teamName: recap.name,
      record: recStr(recap.record.w, recap.record.l),
      confRecord: recStr(recap.confRecord.w, recap.confRecord.l),
      conference: recap.conference,
      finalRank: recap.finalRank,
      bowlResult: recap.bowlResult,
      note: recap.summary,
    };
    state.history.push(entry);
    return entry;
  }

  async function startNextSeason() {
    if (!state.teamId) return;
    if (state.phase !== "complete") { toast("Finish the season first"); return; }
    busy("Building the " + (state.seasonYear + 1) + " schedule");
    await nextFrame();
    try {
      archiveSeason();
      const nextYear = state.seasonYear + 1;
      state.seasonYear = nextYear;
      state.currentWeek = 1;
      state.results = {};
      state.phase = "regular";
      state.postseason = null;
      state.nonConfOverrides = {};
      state.seasonSeed = ((Date.now() % 1e9) ^ CFBSim.hashSeed(state.teamId + "|" + nextYear)) >>> 0;
      state.generatedSchedule = null;
      ensureGeneratedSchedule();
      activeCache = { key: null, games: null, schedules: null };
      invalidatePolls();
      save();
    } finally {
      busyOff();
    }
    showSeason();
    switchTab("season");
    toast(state.seasonYear + " season ready");
  }

  function resetSeason() {
    if (!state.teamId) return;
    state.results = {};
    state.phase = "regular";
    state.currentWeek = 1;
    state.postseason = null;
    state.nonConfOverrides = {};
    state.seasonSeed = (Date.now() % 1e9) >>> 0;
    state.generatedSchedule = null;
    if (usesGeneratedSchedule()) ensureGeneratedSchedule();
    activeCache = { key: null, games: null, schedules: null };
    invalidatePolls();
    save();
    showSeason();
    switchTab("season");
    toast("Season reset");
  }

  function fullReset() {
    try {
      localStorage.removeItem(STORAGE_KEY);
      LEGACY_KEYS.forEach((k) => localStorage.removeItem(k));
    } catch (_) { /* ignore */ }
    state = createFreshState();
    activeCache = { key: null, games: null, schedules: null };
    invalidatePolls();
    boostCache = { key: null, boost: null };
    showLanding();
    toast("Everything reset");
  }

  function confirmModal(title, body, label, onYes) {
    $("#modalTitle").textContent = title;
    $("#modalBody").innerHTML = '<p>' + esc(body) + "</p>" +
      '<div class="recap-actions"><button type="button" class="btn btn-danger" id="btnConfirmYes">' + esc(label) + "</button>" +
      '<button type="button" class="btn" data-close="modal">Cancel</button></div>';
    $("#modal").hidden = false;
    $("#btnConfirmYes").addEventListener("click", () => {
      $("#modal").hidden = true;
      onYes();
    });
  }

  /* ------------------------------------------------------------------ */
  /* Global events                                                       */
  /* ------------------------------------------------------------------ */
  function closeOverlays() {
    $("#modal").hidden = true;
    $("#sheet").hidden = true;
  }

  function wireEvents() {
    document.addEventListener("click", (ev) => {
      const closer = ev.target.closest("[data-close]");
      if (closer) { closeOverlays(); return; }

      const teamCard = ev.target.closest("[data-team]");
      if (teamCard) { pickTeam(teamCard.dataset.team); return; }

      const buy = ev.target.closest("[data-buy]");
      if (buy) { buyPlayer(buy.dataset.buy); return; }

      const tabBtn = ev.target.closest("#tabbar .tab");
      if (tabBtn) { switchTab(tabBtn.dataset.tab, true); return; }

      const seg = ev.target.closest(".seg-btn");
      if (seg) {
        if (seg.closest("#leagueSeg")) { leagueSub = seg.dataset.sub; renderLeague(); }
        else if (seg.closest("#statsSeg")) { statsSub = seg.dataset.sub; renderStats(); }
        return;
      }

      const chip = ev.target.closest("#shopPosChips .chip");
      if (chip) {
        shopFilter.pos = chip.dataset.pos || "";
        shopFilter.limit = 60;
        $$("#shopPosChips .chip").forEach((c) => c.classList.toggle("active", c === chip));
        renderShopGrid();
        return;
      }

      const afford = ev.target.closest("[data-afford]");
      if (afford) {
        shopFilter.afford = !shopFilter.afford;
        shopFilter.limit = 60;
        afford.classList.toggle("active", shopFilter.afford);
        renderShopGrid();
        return;
      }

      const act = ev.target.closest("[data-act]");
      if (!act) return;
      const name = act.dataset.act;
      if (name === "shop-more") { shopFilter.limit += 60; renderShopGrid(); return; }
      if (name === "shop-all") { shopFilter.afford = false; showShop(); return; }
      if (name === "advance") { advancePrimary(); return; }
      if (name === "sim-4") { simWeeks(4); return; }
      if (name === "sim-end") { simToEndOfSeason(); return; }
      if (name === "next-season") { startNextSeason(); return; }
      if (name === "open-shop") { closeOverlays(); showShop(); return; }
      if (name === "open-board") { closeOverlays(); showBoard(); return; }
      if (name === "submit-board") { closeOverlays(); openSubmitModal(); return; }
      if (name === "how") { closeOverlays(); openHow(); return; }
      if (name === "tab") { closeOverlays(); switchTab(act.dataset.tab, true); return; }
      if (name === "box") { openBoxModal(act.dataset.event); return; }
      if (name === "change-team") { closeOverlays(); showPicker(); return; }
      if (name === "reset-season") {
        closeOverlays();
        confirmModal("Reset this season?", "All games and results for " + state.seasonYear + " are deleted. Coins, shop players, and history stay.", "Reset season", resetSeason);
        return;
      }
      if (name === "full-reset") {
        closeOverlays();
        confirmModal("Full reset?", "Deletes the dynasty, coins, shop players, and history from this browser.", "Delete everything", fullReset);
      }
    });

    $("#btnModeCFB").addEventListener("click", () => {
      if (state.teamId) showSeason();
      else showPicker();
    });
    $("#btnLandingBoard").addEventListener("click", showBoard);
    $("#btnBrowseShop").addEventListener("click", showShop);
    $("#btnBrowseLeaderboard").addEventListener("click", showBoard);
    $("#btnMenu").addEventListener("click", openMenu);
    $("#coinChip").addEventListener("click", showShop);
    $("#btnTeamHome").addEventListener("click", () => switchTab("season"));
    $("#btnShopBack").addEventListener("click", () => { if (state.teamId) showSeason(); else showLanding(); });
    $("#btnLeaderboardBack").addEventListener("click", () => { if (state.teamId) showSeason(); else showLanding(); });
    $("#btnLeaderboardRefresh").addEventListener("click", () => { boardCache.loaded = false; showBoard(); });
    $("#teamSearch").addEventListener("input", renderPicker);
    $("#confFilter").addEventListener("change", renderPicker);
    $("#shopSearch").addEventListener("input", () => { shopFilter.limit = 60; renderShopGrid(); });
    $("#shopTeamFilter").addEventListener("change", () => { shopFilter.limit = 60; renderShopGrid(); });
    $("#shopSort").addEventListener("change", () => { shopFilter.limit = 60; renderShopGrid(); });
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") closeOverlays();
    });
  }

  /* ------------------------------------------------------------------ */
  /* Boot                                                                */
  /* ------------------------------------------------------------------ */
  async function boot() {
    load();
    try {
      const [data, alltime] = await Promise.all([
        fetch("data/cfb-2026.json").then((r) => { if (!r.ok) throw new Error("data/cfb-2026.json"); return r.json(); }),
        fetch("data/alltime-players.json").then((r) => (r.ok ? r.json() : { players: [], teams: {} })),
      ]);
      DATA = data;
      ALLTIME = alltime;
    } catch (err) {
      console.error(err);
      document.body.insertAdjacentHTML("afterbegin",
        '<div style="padding:16px;background:#7f1d1d;color:#fff">Could not load sim data. Serve the site over http (GitHub Pages) instead of opening the file directly.</div>');
      return;
    }
    wireEvents();
    if (!state.teamId) { showLanding(); return; }
    if (usesGeneratedSchedule() && !state.generatedSchedule) {
      busy("Rebuilding " + state.seasonYear + " schedule");
      await nextFrame();
      ensureGeneratedSchedule();
      busyOff();
      save();
    }
    await computeBoost();
    showSeason();
  }

  boot();
})();
