#!/usr/bin/env python3
"""Add height, weight, headshot from ESPN public roster API onto data/rosters/{id}.json.
Preserves existing TeamCrafters OVRs and depth charts.
"""
import json, os, re, time, urllib.request
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
ROSTER_DIR = ROOT / "data" / "rosters"
UA = {"User-Agent": "Mozilla/5.0 (compatible; cfb-sim/1.0)"}

def norm(n):
    return re.sub(r"[^a-z0-9]", "", (n or "").lower())

def fetch(tid):
    url = f"https://site.api.espn.com/apis/site/v2/sports/football/college-football/teams/{tid}/roster"
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)

def main():
    ids = sorted(p.stem for p in ROSTER_DIR.glob("*.json"))
    ok = err = 0
    for i, tid in enumerate(ids):
        path = ROSTER_DIR / f"{tid}.json"
        try:
            local = json.loads(path.read_text())
            data = fetch(tid)
            by_name, by_jp = {}, {}
            for group in data.get("athletes") or []:
                for p in group.get("items") or []:
                    name = p.get("displayName") or p.get("fullName")
                    pos = (p.get("position") or {}).get("abbreviation") or ""
                    j = str(p.get("jersey") or "")
                    ht = p.get("displayHeight") or None
                    if not ht and p.get("height"):
                        ht = f"{int(p['height']//12)}'{int(p['height']%12)}\""
                    wt = p.get("displayWeight") or None
                    if not wt and p.get("weight"):
                        wt = f"{int(p['weight'])} lbs"
                    hs = (p.get("headshot") or {}).get("href")
                    entry = {"ht": ht, "wt": wt, "hs": hs}
                    if name: by_name[norm(name)] = entry
                    if j and pos: by_jp[(j, pos)] = entry
            for p in local.get("players") or []:
                e = by_name.get(norm(p.get("n"))) or by_jp.get((str(p.get("j") or ""), p.get("p") or ""))
                if not e: continue
                if e.get("ht"): p["ht"] = e["ht"]
                if e.get("wt"): p["wt"] = e["wt"]
                if e.get("hs"): p["hs"] = e["hs"]
            local["meta"] = dict(local.get("meta") or {}, enriched=True, htWtSource="espn-roster")
            path.write_text(json.dumps(local, separators=(",", ":")))
            ok += 1
            if (i + 1) % 20 == 0:
                print(f"  {i+1}/{len(ids)}")
            time.sleep(0.08)
        except Exception as ex:
            err += 1
            print("ERR", tid, ex)
    print(f"Done ok={ok} err={err}")

if __name__ == "__main__":
    main()
