#!/usr/bin/env python3
"""Build data/matchup.json for the Game Matchup tool.

Reuses TeamCrafters team OVRs from data/cfb-2026.json (same as Season Sim) and
calibrates an FPI/SP+ win-probability model on completed FBS games from the
CFB Team Hub snapshot (default: ../cfb-team-hub/data/teams.json).
"""
from __future__ import annotations

import argparse
import json
import statistics
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
HFA = 2.5


def slugify(short: str, abbr: str) -> str:
    s = (short or "").lower()
    for ch in ["'", "'", ".", ",", "&"]:
        s = s.replace(ch, "")
    return s.replace(" ", "-") or (abbr or "").lower()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument(
        "--hub",
        default=str(ROOT.parent / "cfb-team-hub" / "data" / "teams.json"),
        help="Path to cfb-team-hub data/teams.json",
    )
    ap.add_argument("--sim", default=str(ROOT / "data" / "cfb-2026.json"))
    ap.add_argument("--out", default=str(ROOT / "data" / "matchup.json"))
    args = ap.parse_args()

    hub = json.loads(Path(args.hub).read_text())
    sim = json.loads(Path(args.sim).read_text())
    meta = hub["meta"]
    teams_hub = hub["teams"]
    by_id = {str(t["id"]): t for t in teams_hub}
    by_tc = sim["teams"]

    games, seen = [], set()
    for t in teams_hub:
        tid = str(t["id"])
        for g in t.get("sched") or []:
            if not g.get("done") or not g.get("fbs"):
                continue
            oid = str(g.get("o"))
            if oid not in by_id:
                continue
            key = str(g.get("id") or f"{g.get('d')}-{tid}-{oid}")
            if key in seen:
                continue
            seen.add(key)
            us, them = g.get("us"), g.get("them")
            if us is None or them is None:
                continue
            ha = g.get("ha") or "h"
            if ha == "h":
                home, away, hs, aws, site = tid, oid, float(us), float(them), "home"
            elif ha == "a":
                home, away, hs, aws, site = oid, tid, float(them), float(us), "home"
            else:
                home, away, hs, aws, site = tid, oid, float(us), float(them), "neutral"
            games.append(
                {
                    "home": home,
                    "away": away,
                    "hs": hs,
                    "as": aws,
                    "margin": hs - aws,
                    "total": hs + aws,
                    "site": site,
                }
            )

    def fpi_strength(tid: str) -> float:
        t = by_id[tid]
        sp = (t.get("sp") or {}).get("r") or 0
        return 0.65 * float(t["fpi"]["fpi"]) + 0.35 * float(sp)

    def pred_margin(home: str, away: str, site: str) -> float:
        return fpi_strength(home) - fpi_strength(away) + (HFA if site != "neutral" else 0.0)

    residuals, abs_err, correct, decided = [], [], 0, 0
    for g in games:
        pm = pred_margin(g["home"], g["away"], g["site"])
        residuals.append(g["margin"] - pm)
        abs_err.append(abs(g["margin"] - pm))
        if g["margin"] == 0:
            continue
        decided += 1
        if (pm > 0) == (g["margin"] > 0):
            correct += 1

    sd = statistics.pstdev(residuals) if residuals else 14.0
    mae = statistics.mean(abs_err) if abs_err else 0.0
    bias = statistics.mean(residuals) if residuals else 0.0
    acc = correct / decided if decided else 0.0
    avg_total = statistics.mean(g["total"] for g in games) if games else 52.0

    def off_str(tid: str) -> float:
        t = by_id[tid]
        return 0.6 * float(t["fpi"]["off"]) + 0.4 * float((t.get("sp") or {}).get("o") or 0)

    def def_str(tid: str) -> float:
        t = by_id[tid]
        sp_d = float((t.get("sp") or {}).get("d") or 0)
        return 0.6 * float(t["fpi"]["dfn"]) + 0.4 * (-(sp_d - 25.94))

    xs, ys = [], []
    for g in games:
        edge = (off_str(g["home"]) - def_str(g["away"])) + (
            off_str(g["away"]) - def_str(g["home"])
        )
        xs.append(edge)
        ys.append(g["total"])
    xbar, ybar = statistics.mean(xs), statistics.mean(ys)
    denom = sum((x - xbar) ** 2 for x in xs) or 1.0
    b = sum((x - xbar) * (y - ybar) for x, y in zip(xs, ys)) / denom
    a = ybar - b * xbar

    out_teams = []
    for t in teams_hub:
        tid = str(t["id"])
        tc = by_tc.get(tid) or {}
        fpi = t["fpi"]
        sp = t.get("sp") or {}
        s = t.get("s") or {}
        short, abbr = t["short"], t["abbr"]
        out_teams.append(
            {
                "id": tid,
                "name": t["display"],
                "short": short,
                "abbr": abbr,
                "loc": t["loc"],
                "conf": t["confName"],
                "confAbbr": t.get("conf"),
                "color": "#" + (t.get("color") or "133369"),
                "alt": "#" + (t.get("alt") or "999999"),
                "logo": t.get("logo"),
                "rec": (t.get("rec") or {}).get("o"),
                "confRec": (t.get("rec") or {}).get("c"),
                "ap": (t.get("poll") or {}).get("ap"),
                "coaches": (t.get("poll") or {}).get("coaches"),
                "ovr": int(round(float(tc.get("overall") or 70))),
                "off": int(round(float(tc.get("offense") or 70))),
                "dfn": int(round(float(tc.get("defense") or 70))),
                "ratingsSource": tc.get("ratingsSource") or "teamcrafters-CFB27-10-02-26",
                "fpi": round(float(fpi["fpi"]), 3),
                "fpiOff": round(float(fpi["off"]), 3),
                "fpiDef": round(float(fpi["dfn"]), 3),
                "fpiSt": round(float(fpi.get("st") or 0), 3),
                "fpiRk": fpi.get("rk"),
                "sp": round(float(sp.get("r") or 0), 2),
                "spOff": round(float(sp.get("o") or 0), 2),
                "spDef": round(float(sp.get("d") or 0), 2),
                "spRk": sp.get("rk"),
                "strength": round(fpi_strength(tid), 3),
                "offEdge": round(off_str(tid), 3),
                "defEdge": round(def_str(tid), 3),
                "ppg": s.get("ppg"),
                "oppPpg": s.get("opp_ppg"),
                "ypg": s.get("ypg"),
                "oppYpg": s.get("opp_ypg"),
                "passYpg": s.get("pass_ypg"),
                "rushYpg": s.get("rush_ypg"),
                "toMargin": s.get("to_margin"),
                "slug": slugify(short, abbr),
            }
        )

    counts = Counter(t["slug"] for t in out_teams)
    for t in out_teams:
        if counts[t["slug"]] > 1:
            t["slug"] = t["abbr"].lower()

    out_teams.sort(key=lambda x: (-x["ovr"], -x["fpi"], x["short"]))
    for i, t in enumerate(out_teams, 1):
        t["ovrRk"] = i
    for i, t in enumerate(sorted(out_teams, key=lambda x: -x["off"]), 1):
        t["offRk"] = i
    for i, t in enumerate(sorted(out_teams, key=lambda x: -x["dfn"]), 1):
        t["dfnRk"] = i

    payload = {
        "meta": {
            "season": int(hub.get("meta", {}).get("season") or sim.get("season") or 2026),
            "built": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "sourceHubBuilt": meta.get("built"),
            "fpiUpdated": meta.get("fpi_updated"),
            "lastFinal": meta.get("last_final"),
            "spPublished": (meta.get("sp") or {}).get("published"),
            "nTeams": len(out_teams),
            "hfa": HFA,
            "ratings": {
                "display": "TeamCrafters CFB27 overall / offense / defense (40–99), same as Season Sim",
                "playerOvr": "TeamCrafters CFB27 player OVRs on ESPN rosters; estimates labeled ovrSrc=estimate",
            },
            "winModel": {
                "predMargin": "strength_home − strength_away + HFA; strength = 0.65*ESPN_FPI + 0.35*SP+ overall",
                "hfa": HFA,
                "sigma": round(sd, 3),
                "winPct": "Φ(predMargin / σ)",
                "spread": "−predMargin",
                "totalModel": {
                    "a": round(a, 3),
                    "b": round(b, 4),
                    "formula": "a + b*((off_h−def_a)+(off_a−def_h))",
                },
                "calibration": {
                    "games": len(games),
                    "mae": round(mae, 3),
                    "bias": round(bias, 3),
                    "sigma": round(sd, 3),
                    "pickAccuracy": round(acc, 4),
                    "correct": correct,
                    "decided": decided,
                    "avgTotal": round(avg_total, 2),
                    "through": meta.get("last_final"),
                },
            },
        },
        "conferences": sorted({t["conf"] for t in out_teams}),
        "teams": out_teams,
    }
    Path(args.out).write_text(json.dumps(payload, separators=(",", ":")))
    cal = payload["meta"]["winModel"]["calibration"]
    print(
        f"Wrote {args.out} ({len(out_teams)} teams). "
        f"Calibration n={cal['games']} MAE={cal['mae']} σ={cal['sigma']} acc={cal['pickAccuracy']:.1%}"
    )


if __name__ == "__main__":
    main()
