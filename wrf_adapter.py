#!/usr/bin/env python3
"""WRF v1 adapter for restaurant-risk: converts this server's
inspections[] source shape (the shape the fleet alerts worker feeds
on, per ALERTS-INTEGRATION.md) into canonical Watchlist Roster
Format rows (see ../WRF.md).

Source record shape (one per watched location, latest inspection):
  {city, source_id, dba, address, zip, inspection_date,
   native_result, risk_verdict, critical_violations, violations_count}

Run standalone, it fetches real current records from Socrata (the
latest inspected location in each covered city), converts them, and
writes wrf-sample.json beside this file. Run: python3 wrf_adapter.py
"""
import json
import os
import urllib.parse
import urllib.request
from datetime import date

HERE = os.path.dirname(os.path.abspath(__file__))
CITY_CODE = {"nyc": "NYC", "chicago": "CHI", "austin": "ATX", "sf": "SF"}
CITY_STATE = {"nyc": "NY", "chicago": "IL", "austin": "TX", "sf": "CA"}
CITY_NAME = {"nyc": "New York City", "chicago": "Chicago", "austin": "Austin", "sf": "San Francisco"}
EVENTS = ["grade_drop", "violation_increase", "status_change"]


def inspection_to_wrf(rec, roster_id="cust_unassigned"):
    city = rec["city"]
    return {
        "roster_id": roster_id,
        "entity": {
            "kind": "location",
            "fleet_ref": f"restaurant-risk:{CITY_CODE[city]}:{rec['source_id']}",
            "display_name": rec.get("dba"),
            "jurisdiction": CITY_STATE[city],
            "attributes": {
                "city": CITY_NAME[city],
                "city_code": CITY_CODE[city],
                "source_id": rec.get("source_id"),
                "address": rec.get("address"),
                "zip": rec.get("zip"),
                "latest_inspection_date": rec.get("inspection_date"),
                "native_result": rec.get("native_result"),
                "risk_verdict": rec.get("risk_verdict"),
                "critical_violations": rec.get("critical_violations"),
                "violations_count": rec.get("violations_count"),
            },
        },
        "watch": {"events": list(EVENTS), "channels": ["webhook", "email"]},
    }


def inspections_to_wrf(records, roster_id="cust_unassigned"):
    return [inspection_to_wrf(r, roster_id) for r in records]


def soda(domain, did, params):
    url = f"https://{domain}/resource/{did}.json?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers={"User-Agent": "restaurant-risk-wrf-adapter/1.0"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.loads(resp.read().decode())


def fetch_sample_records():
    """One real, currently-listed location per covered city."""
    today = date.today().isoformat()
    recs = []
    rows = soda("data.cityofnewyork.us", "43nn-pn8j", {
        "$select": "camis,dba,building,street,boro,zipcode,inspection_date,score,grade,action",
        "$where": f"inspection_date <= '{today}T23:59:59'", "$order": "inspection_date DESC", "$limit": "1"})
    if rows:
        r = rows[0]
        recs.append({"city": "nyc", "source_id": r["camis"], "dba": r.get("dba"),
                     "address": f"{r.get('building','')} {r.get('street','')}, {r.get('boro','')}, NY {r.get('zipcode','')}".strip(),
                     "zip": r.get("zipcode"), "inspection_date": str(r.get("inspection_date"))[:10],
                     "native_result": f"Grade {r.get('grade')}, score {r.get('score')}, action: {r.get('action')}",
                     "risk_verdict": None, "critical_violations": None, "violations_count": None})
    rows = soda("data.cityofchicago.org", "4ijn-s7e5", {
        "$select": "license_,dba_name,address,zip,inspection_date,results,risk",
        "$where": f"inspection_date <= '{today}T23:59:59'", "$order": "inspection_date DESC", "$limit": "1"})
    if rows:
        r = rows[0]
        recs.append({"city": "chicago", "source_id": r["license_"], "dba": r.get("dba_name"),
                     "address": f"{r.get('address','')}, CHICAGO, IL {r.get('zip','')}".strip(),
                     "zip": r.get("zip"), "inspection_date": str(r.get("inspection_date"))[:10],
                     "native_result": f"Results: {r.get('results')} ({r.get('risk')})",
                     "risk_verdict": None, "critical_violations": None, "violations_count": None})
    rows = soda("data.austintexas.gov", "ecmv-9xxi", {
        "$select": "facility_id,restaurant_name,address,zip_code,inspection_date,score,inspectionscorecategory",
        "$where": f"inspection_date <= '{today}T23:59:59'", "$order": "inspection_date DESC", "$limit": "1"})
    if rows:
        r = rows[0]
        recs.append({"city": "austin", "source_id": r["facility_id"], "dba": r.get("restaurant_name"),
                     "address": r.get("address"), "zip": str(r.get("zip_code") or "")[:5] or None,
                     "inspection_date": str(r.get("inspection_date"))[:10],
                     "native_result": f"Score {r.get('score')} of 100, category {r.get('inspectionscorecategory')}",
                     "risk_verdict": None, "critical_violations": None, "violations_count": None})
    rows = soda("data.sfgov.org", "tvy3-wexg", {
        "$select": "permit_number,dba,street_address,inspection_date,facility_rating_status,violation_count",
        "$where": f"inspection_date <= '{today}T23:59:59'", "$order": "inspection_date DESC", "$limit": "1"})
    if rows:
        r = rows[0]
        recs.append({"city": "sf", "source_id": r["permit_number"], "dba": r.get("dba"),
                     "address": r.get("street_address"), "zip": None,
                     "inspection_date": str(r.get("inspection_date"))[:10],
                     "native_result": f"Facility rating status: {r.get('facility_rating_status')}",
                     "risk_verdict": None, "critical_violations": None,
                     "violations_count": int(r["violation_count"]) if r.get("violation_count") else None})
    return recs


if __name__ == "__main__":
    records = fetch_sample_records()
    rows = inspections_to_wrf(records, roster_id="cust_sample")
    out = os.path.join(HERE, "wrf-sample.json")
    with open(out, "w") as f:
        json.dump(rows, f, indent=2)
    print(f"wrote {out}: {len(rows)} WRF rows from real Socrata records")
    for r in rows:
        print(" ", r["entity"]["fleet_ref"], "|", r["entity"]["display_name"])
