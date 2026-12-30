#!/usr/bin/env python3
"""Probe the four Socrata inspection datasets: row counts and latest
inspection dates (capped at today, which excludes SF future-dated
artifacts). Writes freshness.json and appends refresh.log.
The server itself queries Socrata live; this probe exists to catch
dataset ID changes and stale series (it caught two in preflight:
NYC 43de-pujf retired for 43nn-pn8j, SF LIVES pyih-qa8i frozen in
2019 and replaced by tvy3-wexg). Run: python3 refresh.py
"""
import json
import os
import urllib.parse
import urllib.request
from datetime import datetime, timezone, date

HERE = os.path.dirname(os.path.abspath(__file__))
CITIES = [
    ("nyc", "New York City", "data.cityofnewyork.us", "43nn-pn8j", "inspection_date"),
    ("chicago", "Chicago", "data.cityofchicago.org", "4ijn-s7e5", "inspection_date"),
    ("austin", "Austin", "data.austintexas.gov", "ecmv-9xxi", "inspection_date"),
    ("sf", "San Francisco", "data.sfgov.org", "tvy3-wexg", "inspection_date"),
]


def soda(domain, did, params):
    url = f"https://{domain}/resource/{did}.json?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers={"User-Agent": "restaurant-risk-refresh/1.0"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.loads(resp.read().decode())


def main():
    today = date.today().isoformat()
    out = {"probed_at": datetime.now(timezone.utc).isoformat(), "cities": {}}
    lines = [f"{out['probed_at']} refresh probe"]
    total = 0
    for key, city, domain, did, datef in CITIES:
        try:
            rows = soda(domain, did, {
                "$select": f"count(*) as n, max({datef}) as latest",
                "$where": f"{datef} <= '{today}T23:59:59'",
            })
            r = rows[0]
            n = int(r["n"])
            total += n
            out["cities"][key] = {
                "city": city, "domain": domain, "dataset": did,
                "rows": n,
                "latest_inspection_date": str(r.get("latest") or "")[:10] or None,
            }
            lines.append(f"  {key}: {n} rows, latest {out['cities'][key]['latest_inspection_date']}")
        except Exception as e:
            out["cities"][key] = {"city": city, "domain": domain, "dataset": did, "error": str(e)}
            lines.append(f"  {key}: ERROR {e}")
    out["total_rows"] = total
    with open(os.path.join(HERE, "freshness.json"), "w") as f:
        json.dump(out, f, indent=2)
    with open(os.path.join(HERE, "refresh.log"), "a") as f:
        f.write("\n".join(lines) + "\n")
    print("\n".join(lines))


if __name__ == "__main__":
    main()
