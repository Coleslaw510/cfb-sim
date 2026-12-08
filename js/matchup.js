/* CFB Game Matchup — extends Season Sim data + CFBSim.simulateGame */
(function () {
  "use strict";

  const POS_PREVIEW = [
    ["QB", 1],
    ["RB", 2],
    ["WR", 3],
    ["TE", 1],
    ["OL", 2],
    ["DL", 2],
    ["LB", 2],
    ["DB", 3],
    ["K", 1],
  ];
  const POS_FULL = ["QB", "RB", "WR", "TE", "OL", "DL", "LB", "DB", "K", "P"];

  const state = {
    data: null,
    teamsById: {},
    teamsBySlug: {},
    a: null,
    b: null,
    site: "home", // home = A home, away = B home, neutral
    seriesN: 100,
    rosterCache: {},
  };

  const $ = (sel, el = document) => el.querySelector(sel);
  const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

  function erf(x) {
    const sign = x < 0 ? -1 : 1;
    x = Math.abs(x);
    const a1 = 0.254829592, a2 = -0.284496736, a3 = 1.421413741, a4 = -1.453152027, a5 = 1.061405429, p = 0.3275911;
    const t = 1 / (1 + p * x);
    const y = 1 - ((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t * Math.exp(-x * x);
    return sign * y;
  }
  function phi(z) {
    return 0.5 * (1 + erf(z / Math.SQRT2));
  }
  function clamp(n, lo, hi) {
    return Math.max(lo, Math.min(hi, n));
  }
  function ovrClass(v) {
    if (v >= 90) return "elite";
    if (v >= 82) return "great";
    if (v >= 75) return "good";
    return "";
  }
  function fmtPct(p) {
    return (p * 100).toFixed(p >= 0.995 || p <= 0.005 ? 1 : 1) + "%";
  }
  function fmtSpread(x) {
    const v = Math.round(x * 10) / 10;
    return (v > 0 ? "+" : "") + v.toFixed(1);
  }
  function escapeHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /** Site from A's perspective for projection: +HFA if A is home. */
  function projection(a, b, site) {
    const wm = state.data.meta.winModel;
    const sigma = wm.sigma || 12;
    const hfa = wm.hfa || 2.5;
    let boost = 0;
    if (site === "home") boost = hfa;
    else if (site === "away") boost = -hfa;
    const marginA = (a.strength - b.strength) + boost; // expected A − B
    const tm = wm.totalModel || { a: 52, b: 0 };
    // off/def edges stored on teams; fall back to FPI components
    const offA = a.offEdge != null ? a.offEdge : a.fpiOff;
    const defA = a.defEdge != null ? a.defEdge : a.fpiDef;
    const offB = b.offEdge != null ? b.offEdge : b.fpiOff;
    const defB = b.defEdge != null ? b.defEdge : b.fpiDef;
    let total = tm.a + tm.b * ((offA - defB) + (offB - defA));
    total = clamp(total, 35, 85);
    // Split total by logistic of margin
    const shareA = phi(marginA / (sigma * 0.85));
    // More stable split: average ± margin/2
    let scoreA = total / 2 + marginA / 2;
    let scoreB = total / 2 - marginA / 2;
    scoreA = clamp(scoreA, 7, 60);
    scoreB = clamp(scoreB, 7, 60);
    // Rescale lightly to keep total
    const s = scoreA + scoreB;
    if (s > 0) {
      scoreA *= total / s;
      scoreB *= total / s;
    }
    const winA = clamp(phi(marginA / sigma), 0.001, 0.999);
    return {
      marginA,
      spreadA: -marginA, // betting spread for A (negative = favorite)
      total: scoreA + scoreB,
      scoreA,
      scoreB,
      winA,
      winB: 1 - winA,
      sigma,
      hfa: boost,
      shareA,
    };
  }

  function parseHash() {
    const h = (location.hash || "").replace(/^#/, "");
    const params = {};
    h.split("&").forEach((part) => {
      const [k, v] = part.split("=");
      if (k) params[decodeURIComponent(k)] = decodeURIComponent(v || "");
    });
    return params;
  }
  function writeHash() {
    if (!state.a || !state.b) return;
    const parts = [
      "a=" + encodeURIComponent(state.a.slug),
      "b=" + encodeURIComponent(state.b.slug),
      "site=" + encodeURIComponent(state.site),
    ];
    history.replaceState(null, "", "#" + parts.join("&"));
  }

  function teamLabel(t) {
    if (!t) return "";
    const rank = t.ap ? `#${t.ap} ` : "";
    return rank + t.short;
  }

  function bindSearch(input, suggest, which) {
    let items = [];
    let sel = 0;
    function render(q) {
      const query = (q || "").trim().toLowerCase();
      items = state.data.teams.filter((t) => {
        if (!query) return true;
        return (
          t.short.toLowerCase().includes(query) ||
          t.name.toLowerCase().includes(query) ||
          t.abbr.toLowerCase().includes(query) ||
          (t.conf || "").toLowerCase().includes(query)
        );
      }).slice(0, 12);
      if (!items.length) {
        suggest.hidden = true;
        return;
      }
      sel = 0;
      suggest.innerHTML = items
        .map(
          (t, i) =>
            `<div class="it${i === 0 ? " sel" : ""}" data-id="${t.id}">
              <img src="${t.logo}" alt="" />
              <div><div class="nm">${escapeHtml(t.short)}</div>
              <div class="sub">${escapeHtml(t.conf)} · OVR ${t.ovr}${t.ap ? " · AP #" + t.ap : ""}</div></div>
            </div>`
        )
        .join("");
      suggest.hidden = false;
    }
    input.addEventListener("focus", () => render(input.value));
    input.addEventListener("input", () => render(input.value));
    input.addEventListener("keydown", (e) => {
      if (suggest.hidden || !items.length) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        sel = (sel + 1) % items.length;
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        sel = (sel - 1 + items.length) % items.length;
      } else if (e.key === "Enter") {
        e.preventDefault();
        pick(items[sel]);
        return;
      } else if (e.key === "Escape") {
        suggest.hidden = true;
        return;
      } else return;
      $$(".it", suggest).forEach((el, i) => el.classList.toggle("sel", i === sel));
    });
    suggest.addEventListener("mousedown", (e) => {
      const it = e.target.closest(".it");
      if (!it) return;
      e.preventDefault();
      const t = state.teamsById[it.dataset.id];
      if (t) pick(t);
    });
    document.addEventListener("click", (e) => {
      if (!suggest.contains(e.target) && e.target !== input) suggest.hidden = true;
    });
    function pick(t) {
      if (which === "a") state.a = t;
      else state.b = t;
      input.value = t.short;
      suggest.hidden = true;
      onMatchupChanged();
    }
  }

  async function loadRoster(teamId) {
    if (state.rosterCache[teamId]) return state.rosterCache[teamId];
    try {
      const res = await fetch("data/rosters/" + teamId + ".json");
      if (!res.ok) throw new Error("missing");
      const data = await res.json();
      state.rosterCache[teamId] = data;
      return data;
    } catch (e) {
      state.rosterCache[teamId] = null;
      return null;
    }
  }

  function starters(roster, pos, n) {
    if (!roster || !roster.depth || !roster.players) return [];
    const idxs = roster.depth[pos] || [];
    return idxs.slice(0, n).map((i) => roster.players[i]).filter(Boolean);
  }

  function renderRosterPreview() {
    const wrap = $("#rosterPreview");
    const grid = $("#rosterPreviewGrid");
    if (!state.a || !state.b) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    Promise.all([loadRoster(state.a.id), loadRoster(state.b.id)]).then(([ra, rb]) => {
      grid.innerHTML = [state.a, state.b]
        .map((t, idx) => {
          const r = idx === 0 ? ra : rb;
          const groups = POS_PREVIEW.map(([pos, n]) => {
            const ps = starters(r, pos, n);
            if (!ps.length) return "";
            return `<div class="pos-block"><div class="pl">${pos}</div>${ps
              .map((p) => {
                const oc = ovrClass(p.ovr || 0);
                return `<div class="starter"><span class="who"><span class="j">#${escapeHtml(
                  p.j || "—"
                )}</span> ${escapeHtml(p.n)}${p.c ? ` <span class="j">${escapeHtml(p.c)}</span>` : ""}</span>
                <span class="ovr ${oc}" title="TeamCrafters OVR">${p.ovr != null ? p.ovr : "—"}</span></div>`;
              })
              .join("")}</div>`;
          }).join("");
          return `<div class="rp-team">
            <div class="rp-head">
              <div class="nm"><img src="${t.logo}" alt="" /> ${escapeHtml(t.short)}</div>
              <button type="button" class="btn btn-ghost" data-full-roster="${t.id}">Full roster</button>
            </div>
            ${groups || '<p class="muted small">Roster unavailable.</p>'}
          </div>`;
        })
        .join("");
    });
  }

  function openFullRoster(teamId) {
    const t = state.teamsById[teamId];
    const modal = $("#rosterModal");
    $("#rosterModalTitle").textContent = (t ? t.name : "Team") + " — full roster";
    $("#rosterModalBody").innerHTML = '<p class="muted">Loading…</p>';
    modal.hidden = false;
    loadRoster(teamId).then((r) => {
      if (!r) {
        $("#rosterModalBody").innerHTML = '<p class="muted">No roster on file for this team.</p>';
        return;
      }
      const html = POS_FULL.map((pos) => {
        const idxs = (r.depth && r.depth[pos]) || [];
        const players = idxs.map((i) => r.players[i]).filter(Boolean);
        if (!players.length) return "";
        const rows = players
          .map((p) => {
            const src = p.ovrSrc === "estimate" ? "est." : "TC";
            return `<tr>
              <td>${escapeHtml(p.j || "")}</td>
              <td>${escapeHtml(p.n || "")}</td>
              <td>${escapeHtml(p.c || "")}</td>
              <td>${escapeHtml(p.ht || "")}</td>
              <td>${escapeHtml(p.wt || "")}</td>
              <td class="num" title="${src}">${p.ovr != null ? p.ovr : "—"}</td>
            </tr>`;
          })
          .join("");
        return `<div class="depth-group"><h3>${pos}</h3>
          <table class="depth-table"><thead><tr>
            <th>#</th><th>Name</th><th>Class</th><th>Ht</th><th>Wt</th><th>OVR</th>
          </tr></thead><tbody>${rows}</tbody></table></div>`;
      }).join("");
      $("#rosterModalBody").innerHTML =
        `<p class="muted small" style="margin-top:0">Player OVRs are TeamCrafters CFB27 (or class-based estimates). Height/weight from ESPN when available.</p>` +
        html;
    });
  }

  function onMatchupChanged() {
    writeHash();
    const matchup = $("#matchup");
    if (!state.a || !state.b) {
      matchup.hidden = true;
      $("#rosterPreview").hidden = true;
      $("#seriesOut").hidden = true;
      $("#gameOut").hidden = true;
      return;
    }
    if (state.a.id === state.b.id) {
      matchup.hidden = true;
      $("#dataHint").textContent = "Pick two different teams.";
      return;
    }
    $("#dataHint").textContent = siteHint();
    matchup.hidden = false;
    renderMatchupHeader();
    renderRosterPreview();
    $("#logoA").hidden = false;
    $("#logoA").src = state.a.logo;
    $("#logoB").hidden = false;
    $("#logoB").src = state.b.logo;
    $("#searchA").value = state.a.short;
    $("#searchB").value = state.b.short;
  }

  function siteHint() {
    if (!state.a || !state.b) return "";
    if (state.site === "home") return `${state.a.short} at home vs ${state.b.short} (+${state.data.meta.hfa} HFA).`;
    if (state.site === "away") return `${state.b.short} at home vs ${state.a.short} (+${state.data.meta.hfa} HFA).`;
    return `${state.a.short} vs ${state.b.short} at a neutral site.`;
  }

  function renderMatchupHeader() {
    const a = state.a, b = state.b;
    const proj = projection(a, b, state.site);
    const siteTxt = state.site === "home" ? a.short + " home" : state.site === "away" ? b.short + " home" : "Neutral site";
    $("#vsHead").innerHTML = `
      <div class="team-block">
        <img src="${a.logo}" alt="" />
        <div>
          <div class="name">${escapeHtml(teamLabel(a))}</div>
          <div class="meta">${escapeHtml(a.conf)} · ${escapeHtml(a.rec || "—")}${a.fpiRk ? " · FPI #" + Math.round(a.fpiRk) : ""}</div>
        </div>
      </div>
      <div class="vs-pill">VS · ${escapeHtml(siteTxt)}</div>
      <div class="team-block right">
        <img src="${b.logo}" alt="" />
        <div>
          <div class="name">${escapeHtml(teamLabel(b))}</div>
          <div class="meta">${escapeHtml(b.conf)} · ${escapeHtml(b.rec || "—")}${b.fpiRk ? " · FPI #" + Math.round(b.fpiRk) : ""}</div>
        </div>
      </div>`;

    function ratingCard(t) {
      return `<div class="rating-card"><div class="lab">${escapeHtml(t.short)} · TeamCrafters</div>
        <div class="ovr-row">
          <div class="ovr-tile"><div class="v ${ovrClass(t.ovr)}">${t.ovr}</div><div class="l">Overall</div><div class="rk">#${t.ovrRk}</div></div>
          <div class="ovr-tile"><div class="v ${ovrClass(t.off)}">${t.off}</div><div class="l">Offense</div><div class="rk">#${t.offRk}</div></div>
          <div class="ovr-tile"><div class="v ${ovrClass(t.dfn)}">${t.dfn}</div><div class="l">Defense</div><div class="rk">#${t.dfnRk}</div></div>
        </div></div>`;
    }
    $("#ratingsRow").innerHTML = ratingCard(a) + ratingCard(b);

    const fav = proj.winA >= 0.5 ? a : b;
    const favPct = Math.max(proj.winA, proj.winB);
    $("#projRow").innerHTML = `
      <div class="proj"><div class="l">${escapeHtml(a.abbr)} win %</div><div class="v">${fmtPct(proj.winA)}</div>
        <div class="winbar"><i class="a" style="width:${(proj.winA * 100).toFixed(2)}%"></i><i class="b" style="width:${(proj.winB * 100).toFixed(2)}%"></i></div>
        <div class="sub">${escapeHtml(b.abbr)} ${fmtPct(proj.winB)}</div></div>
      <div class="proj"><div class="l">Projected score</div><div class="v">${proj.scoreA.toFixed(1)} – ${proj.scoreB.toFixed(1)}</div>
        <div class="sub">Fav: ${escapeHtml(fav.abbr)} ${fmtPct(favPct)}</div></div>
      <div class="proj"><div class="l">Spread (${escapeHtml(a.abbr)})</div><div class="v">${fmtSpread(proj.spreadA)}</div>
        <div class="sub">Model margin ${proj.marginA >= 0 ? "+" : ""}${proj.marginA.toFixed(1)}</div></div>
      <div class="proj"><div class="l">Projected total</div><div class="v">${proj.total.toFixed(1)}</div>
        <div class="sub">σ = ${proj.sigma.toFixed(1)} pts · HFA adj ${proj.hfa >= 0 ? "+" : ""}${proj.hfa.toFixed(1)}</div></div>`;
  }

  function simTeamsForEngine() {
    // CFBSim expects {id, offense, defense, overall}
    return {
      home: toEngineSide(true),
      away: toEngineSide(false),
      neutral: state.site === "neutral",
      proj: projection(state.a, state.b, state.site),
    };
  }

  function toEngineSide(isHomeSlot) {
    // Map A/B + site onto home/away for the engine.
    // Engine "home" gets HFA unless neutral. We pass homeExp/awayExp so HFA is already in projection.
    let team, expKey;
    if (state.site === "home") {
      team = isHomeSlot ? state.a : state.b;
    } else if (state.site === "away") {
      team = isHomeSlot ? state.b : state.a;
    } else {
      team = isHomeSlot ? state.a : state.b;
    }
    return {
      id: team.id,
      offense: team.off,
      defense: team.dfn,
      overall: team.ovr,
      short: team.short,
      abbr: team.abbr,
      logo: team.logo,
      ref: team,
    };
  }

  function projectedExps(proj) {
    // Convert A/B projected scores into engine home/away expected points.
    if (state.site === "away") {
      return { homeExp: proj.scoreB, awayExp: proj.scoreA };
    }
    return { homeExp: proj.scoreA, awayExp: proj.scoreB };
  }

  async function runOneSim(seedExtra) {
    const { home, away, neutral, proj } = simTeamsForEngine();
    const exps = projectedExps(proj);
    const [homeRoster, awayRoster] = await Promise.all([loadRoster(home.id), loadRoster(away.id)]);
    const result = CFBSim.simulateGame(home, away, {
      eventId: `matchup-${home.id}-${away.id}-${state.site}-${seedExtra || Date.now()}`,
      week: 0,
      seasonSeed: seedExtra || (Math.random() * 1e9) | 0,
      neutralSite: neutral,
      homeExp: exps.homeExp,
      awayExp: exps.awayExp,
      homeRoster,
      awayRoster,
      label: "Matchup",
    });
    return { result, home, away, proj, neutral };
  }

  function splitQuarters(total, rng) {
    // Distribute points into 4 quarters with late-game lean; keep sum exact.
    const weights = [0.22 + rng() * 0.06, 0.24 + rng() * 0.06, 0.22 + rng() * 0.06, 0.26 + rng() * 0.06];
    const s = weights.reduce((a, b) => a + b, 0);
    let raw = weights.map((w) => Math.round((total * w) / s));
    let diff = total - raw.reduce((a, b) => a + b, 0);
    let i = 3;
    while (diff !== 0) {
      const step = diff > 0 ? 1 : -1;
      if (raw[i] + step >= 0) {
        raw[i] += step;
        diff -= step;
      }
      i = (i + 3) % 4;
    }
    return raw;
  }

  function scoringSummary(result, home, away, rng) {
    const drives = [];
    function addScores(team, pts, isHome) {
      let left = pts;
      let q = 1;
      while (left >= 3 && drives.length < 20) {
        const td = left >= 7 && rng() < 0.72;
        const add = td ? 7 : 3;
        if (add > left && left >= 3) {
          drives.push({ q, team: team.abbr, pts: 3, play: "FG" });
          left -= 3;
        } else if (add <= left) {
          drives.push({
            q,
            team: team.abbr,
            pts: add,
            play: td ? "TD" : "FG",
          });
          left -= add;
        } else break;
        if (rng() < 0.35) q = Math.min(4, q + 1);
        else if (rng() < 0.2) q = Math.min(4, q + 1);
      }
      if (result.ot && left === 0) {
        /* OT already in final */
      }
    }
    addScores(home, result.homeScore, true);
    addScores(away, result.awayScore, false);
    // sort loosely by quarter
    drives.sort((x, y) => x.q - y.q || (x.team === home.abbr ? -1 : 1));
    return drives;
  }

  function mulberry32(a) {
    return function () {
      let t = (a += 0x6d2b79f5);
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  async function simOnce() {
    if (!state.a || !state.b) return;
    $("#seriesOut").hidden = true;
    const seed = (Math.random() * 1e9) | 0;
    const { result, home, away } = await runOneSim(seed);
    const rng = mulberry32(seed ^ 0xabc);
    const hs0 = result.homeStats || {};
    const as0 = result.awayStats || {};
    const realQ = (q, total) => Array.isArray(q) && q.length === 4 && q.reduce((a, b) => a + b, 0) <= total;
    const hq = realQ(hs0.quarters, result.homeScore)
      ? hs0.quarters.slice()
      : splitQuarters(result.homeScore - (result.ot ? Math.min(result.homeScore, 8) : 0), rng);
    const aq = realQ(as0.quarters, result.awayScore)
      ? as0.quarters.slice()
      : splitQuarters(result.awayScore - (result.ot ? Math.min(result.awayScore, 8) : 0), rng);
    // any points past the four quarters are overtime (or a safety correction)
    const drives = scoringSummary(result, home, away, rng);
    const out = $("#gameOut");
    out.hidden = false;
    const hs = result.homeStats || {};
    const as = result.awayStats || {};
    out.innerHTML = `
      <div class="card-head"><h2>Final${result.ot ? " (OT)" : ""}</h2>
        <span class="muted small">Single simulation · drive-based engine</span></div>
      <div class="scoreboard">
        <div class="team-block">
          <img src="${home.logo}" alt="" />
          <div><div class="name">${escapeHtml(home.short)}</div><div class="score">${result.homeScore}</div></div>
        </div>
        <div class="mid">FINAL${result.ot ? "<br>OT" : ""}</div>
        <div class="team-block right">
          <img src="${away.logo}" alt="" />
          <div><div class="name">${escapeHtml(away.short)}</div><div class="score">${result.awayScore}</div></div>
        </div>
      </div>
      <table class="quarters">
        <thead><tr><th>Team</th><th>1</th><th>2</th><th>3</th><th>4</th>${result.ot ? "<th>OT</th>" : ""}<th>T</th></tr></thead>
        <tbody>
          <tr><td>${escapeHtml(home.abbr)}</td>${hq.map((x) => `<td>${x}</td>`).join("")}${
            result.ot ? `<td>${Math.max(0, result.homeScore - hq.reduce((a, b) => a + b, 0))}</td>` : ""
          }<td><b>${result.homeScore}</b></td></tr>
          <tr><td>${escapeHtml(away.abbr)}</td>${aq.map((x) => `<td>${x}</td>`).join("")}${
            result.ot ? `<td>${Math.max(0, result.awayScore - aq.reduce((a, b) => a + b, 0))}</td>` : ""
          }<td><b>${result.awayScore}</b></td></tr>
        </tbody>
      </table>
      <div class="stat-grid">
        ${statTable(home.short, hs)}
        ${statTable(away.short, as)}
      </div>
      <div class="leaders">
        ${leadersCard(home.short, result.homeLeaders)}
        ${leadersCard(away.short, result.awayLeaders)}
      </div>
      <div class="scoring">
        <h3 style="margin:14px 0 6px;font-size:0.95rem">Scoring summary</h3>
        ${
          drives.length
            ? drives
                .map(
                  (d) =>
                    `<div class="drive"><span class="q">Q${d.q}</span><span class="pts">${d.pts}</span>
                    <span><b>${escapeHtml(d.team)}</b> ${d.play}</span></div>`
                )
                .join("")
            : '<p class="muted small">No scoring drives.</p>'
        }
      </div>`;
    out.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function statTable(name, st) {
    const rows = [
      ["Total yards", st.totalYds],
      ["Pass yards", `${st.passYds} (${st.completions}/${st.passAtt})`],
      ["Rush yards", `${st.rushYds} (${st.rushAtt} att)`],
      ["Turnovers", st.turnovers],
      ["3rd downs", `${st.thirdDownConv}/${st.thirdDownAtt}`],
      ["Time of poss", st.timeOfPoss],
    ];
    return `<div><h3 style="margin:0 0 6px;font-size:0.92rem">${escapeHtml(name)}</h3>
      <table class="stat-table"><tbody>
      ${rows.map(([k, v]) => `<tr><th>${k}</th><td class="num">${v == null ? "—" : escapeHtml(v)}</td></tr>`).join("")}
      </tbody></table></div>`;
  }

  function leadersCard(name, L) {
    if (!L) return "";
    const p = L.passing || {};
    const rushes = L.rushing || [];
    const recs = L.receiving || [];
    return `<div class="leader-card"><h3>${escapeHtml(name)} leaders</h3>
      <div class="ln"><b>Pass</b> ${escapeHtml(p.name || "—")} ${p.comp || 0}/${p.att || 0}, ${p.yds || 0} yds, ${p.td || 0} TD</div>
      ${rushes
        .map((r) => `<div class="ln"><b>Rush</b> ${escapeHtml(r.name)} ${r.att} att, ${r.yds} yds, ${r.td} TD</div>`)
        .join("")}
      ${recs
        .map((r) => `<div class="ln"><b>Rec</b> ${escapeHtml(r.name)} ${r.rec} rec, ${r.yds} yds, ${r.td} TD</div>`)
        .join("")}
    </div>`;
  }

  async function simSeries() {
    if (!state.a || !state.b) return;
    $("#gameOut").hidden = true;
    const N = state.seriesN;
    const out = $("#seriesOut");
    out.hidden = false;
    out.innerHTML = `<p class="muted">Simulating ${N.toLocaleString()} games…</p>`;

    const aId = state.a.id;
    const wins = { a: 0, b: 0 };
    let sumA = 0, sumB = 0;
    let biggestA = null, biggestB = null;
    const margins = []; // A − B from A's perspective

    // Preload rosters once
    await Promise.all([loadRoster(state.a.id), loadRoster(state.b.id)]);

    const batch = Math.min(N, 500);
    for (let start = 0; start < N; start += batch) {
      const end = Math.min(N, start + batch);
      for (let i = start; i < end; i++) {
        const { result, home, away } = await runOneSim(1000 + i * 9973);
        // Map engine home/away back to A/B
        let scoreA, scoreB;
        if (home.id === aId) {
          scoreA = result.homeScore;
          scoreB = result.awayScore;
        } else {
          scoreA = result.awayScore;
          scoreB = result.homeScore;
        }
        sumA += scoreA;
        sumB += scoreB;
        const m = scoreA - scoreB;
        margins.push(m);
        if (m > 0) {
          wins.a++;
          if (!biggestA || m > biggestA.margin) biggestA = { margin: m, scoreA, scoreB };
        } else if (m < 0) {
          wins.b++;
          if (!biggestB || -m > biggestB.margin) biggestB = { margin: -m, scoreA, scoreB };
        } else {
          // OT always breaks ties in engine; treat as home win already. Rare.
          wins.a++;
        }
      }
      out.innerHTML = `<p class="muted">Simulating… ${end.toLocaleString()} / ${N.toLocaleString()}</p>`;
      await new Promise((r) => setTimeout(r, 0));
    }

    const avgA = sumA / N;
    const avgB = sumB / N;
    const proj = projection(state.a, state.b, state.site);

    // Histogram bins of margin A-B
    const bin = 7;
    const minM = Math.min(...margins, -42);
    const maxM = Math.max(...margins, 42);
    const lo = Math.floor(minM / bin) * bin;
    const hi = Math.ceil(maxM / bin) * bin;
    const edges = [];
    for (let x = lo; x <= hi; x += bin) edges.push(x);
    const counts = edges.map(() => 0);
    margins.forEach((m) => {
      let idx = Math.floor((m - lo) / bin);
      idx = clamp(idx, 0, counts.length - 1);
      counts[idx]++;
    });
    const maxC = Math.max(...counts, 1);

    out.innerHTML = `
      <div class="series-hero">
        <div class="eyebrow">Series · ${N.toLocaleString()} sims</div>
        <div class="record">${escapeHtml(state.a.short)} ${wins.a}–${wins.b} ${escapeHtml(state.b.short)}</div>
        <div class="sub">${fmtPct(wins.a / N)} – ${fmtPct(wins.b / N)} · model said ${fmtPct(proj.winA)} – ${fmtPct(proj.winB)}</div>
      </div>
      <div class="series-stats">
        <div class="proj"><div class="l">Avg score</div><div class="v">${avgA.toFixed(1)} – ${avgB.toFixed(1)}</div>
          <div class="sub">Model ${proj.scoreA.toFixed(1)} – ${proj.scoreB.toFixed(1)}</div></div>
        <div class="proj"><div class="l">Avg margin (${escapeHtml(state.a.abbr)})</div>
          <div class="v">${avgA - avgB >= 0 ? "+" : ""}${(avgA - avgB).toFixed(1)}</div>
          <div class="sub">Model ${proj.marginA >= 0 ? "+" : ""}${proj.marginA.toFixed(1)}</div></div>
        <div class="proj"><div class="l">Biggest ${escapeHtml(state.a.abbr)} win</div>
          <div class="v">${biggestA ? `${biggestA.scoreA}–${biggestA.scoreB}` : "—"}</div>
          <div class="sub">${biggestA ? "by " + biggestA.margin : ""}</div></div>
        <div class="proj"><div class="l">Biggest ${escapeHtml(state.b.abbr)} win</div>
          <div class="v">${biggestB ? `${biggestB.scoreA}–${biggestB.scoreB}` : "—"}</div>
          <div class="sub">${biggestB ? "by " + biggestB.margin : ""}</div></div>
      </div>
      <div class="eyebrow">Margin distribution (${escapeHtml(state.a.abbr)} − ${escapeHtml(state.b.abbr)})</div>
      <div class="hist">
        ${counts
          .map((c, i) => {
            const mid = edges[i] + bin / 2;
            const cls = mid < 0 ? "neg" : mid > 0 ? "pos" : "zero";
            const h = Math.max(2, Math.round((c / maxC) * 100));
            return `<div class="bar ${cls}" style="height:${h}%" title="${edges[i]} to ${edges[i] + bin - 1}: ${c}"></div>`;
          })
          .join("")}
      </div>
      <div class="hist-labels"><span>${lo}</span><span>0</span><span>${hi}</span></div>
      <p class="muted small" style="margin:10px 0 0">Full box scores are shown for single sims only. Series results use the same drive engine steered to the FPI projection.</p>`;
    out.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function init() {
    const res = await fetch("data/matchup.json");
    state.data = await res.json();
    state.data.teams.forEach((t) => {
      state.teamsById[t.id] = t;
      state.teamsBySlug[t.slug] = t;
      state.teamsBySlug[t.abbr.toLowerCase()] = t;
    });

    const cal = state.data.meta.winModel.calibration;
    $("#dataHint").textContent = `${state.data.meta.nTeams} FBS teams · ratings via TeamCrafters · win model on ${cal.games} games through ${
      (cal.through || "").slice(0, 10) || "2026"
    } (${(cal.pickAccuracy * 100).toFixed(1)}% pick accuracy).`;
    $("#footerMeta").textContent = `Data through ${(state.data.meta.lastFinal || "").slice(0, 10)} · FPI ${
      (state.data.meta.fpiUpdated || "").slice(0, 10)
    } · σ=${state.data.meta.winModel.sigma} · HFA ${state.data.meta.hfa} · Built ${state.data.meta.built}`;

    bindSearch($("#searchA"), $("#suggestA"), "a");
    bindSearch($("#searchB"), $("#suggestB"), "b");

    $$(".site-col .seg button").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.site = btn.dataset.site;
        $$(".site-col .seg button").forEach((b) => b.setAttribute("aria-pressed", b === btn ? "true" : "false"));
        onMatchupChanged();
      });
    });
    $$("#seriesSeg button").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.seriesN = Number(btn.dataset.n);
        $$("#seriesSeg button").forEach((b) => b.setAttribute("aria-pressed", b === btn ? "true" : "false"));
      });
    });

    $("#btnSwap").addEventListener("click", () => {
      const t = state.a;
      state.a = state.b;
      state.b = t;
      if (state.site === "home") state.site = "away";
      else if (state.site === "away") state.site = "home";
      $$(".site-col .seg button").forEach((b) =>
        b.setAttribute("aria-pressed", b.dataset.site === state.site ? "true" : "false")
      );
      onMatchupChanged();
    });
    $("#btnSimOnce").addEventListener("click", () => simOnce());
    $("#btnSeries").addEventListener("click", () => simSeries());

    $("#rosterPreviewGrid").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-full-roster]");
      if (btn) openFullRoster(btn.getAttribute("data-full-roster"));
    });
    $$("#rosterModal [data-close]").forEach((el) =>
      el.addEventListener("click", () => {
        $("#rosterModal").hidden = true;
      })
    );
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") $("#rosterModal").hidden = true;
    });

    function resolveSlug(s) {
      if (!s) return null;
      const key = String(s).toLowerCase();
      return (
        state.teamsBySlug[key] ||
        state.data.teams.find(
          (t) =>
            t.slug === key ||
            t.abbr.toLowerCase() === key ||
            t.short.toLowerCase().replace(/\s+/g, "-") === key ||
            t.short.toLowerCase() === key.replace(/-/g, " ")
        ) ||
        null
      );
    }

    function applyHash(useDefaults) {
      const params = parseHash();
      const slugA = params.a || params.home || params.teamA;
      const slugB = params.b || params.away || params.teamB;
      if (params.site === "home" || params.site === "away" || params.site === "neutral") {
        state.site = params.site;
      }
      $$(".site-col .seg button").forEach((b) =>
        b.setAttribute("aria-pressed", b.dataset.site === state.site ? "true" : "false")
      );
      const ta = resolveSlug(slugA);
      const tb = resolveSlug(slugB);
      if (ta) state.a = ta;
      if (tb) state.b = tb;
      if (useDefaults && (!state.a || !state.b)) {
        state.a = state.teamsBySlug["ohio-state"] || state.data.teams[1];
        state.b = state.teamsBySlug["iowa"] || state.data.teams[20];
        state.site = "home";
        $$(".site-col .seg button").forEach((b) =>
          b.setAttribute("aria-pressed", b.dataset.site === state.site ? "true" : "false")
        );
      }
      onMatchupChanged();
    }

    window.addEventListener("hashchange", () => applyHash(false));
    applyHash(true);
  }

  init().catch((err) => {
    console.error(err);
    $("#dataHint").textContent = "Failed to load matchup data.";
  });
})();
