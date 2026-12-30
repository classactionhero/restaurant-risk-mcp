# GOLDEN: Restaurant Chain Inspection Risk MCP (07-restaurant-risk)

All cases run against REAL live Socrata data on 2026-12-28, first via
direct Socrata probes, then against the deployed Worker at
https://restaurant-risk-mcp.jzeichner.workers.dev/mcp (curl probes;
the VM's Python urllib truncates large response bodies from this
host, curl reads them fully). Expected shapes below are what the
live calls returned.

## G1. Chain in 2+ cities: McDonald's chain_report (all cities)

Direct Socrata row counts for DBA matching MCDONALD: NYC 1,492 rows,
Chicago 2,676, Austin 189, SF 35. The chain exists in all four
covered cities.
Live chain_report {"chain":"McDonald's"} returned: 567 locations
found across New York City, Chicago, Austin, San Francisco; 69% at
LOW risk; verdict line names the worst location first:
MCDONALD'S, 608 WEST 207 STREET, Manhattan, NY 10034, HIGH, native
"Grade Z, score 32", 3 critical violations, inspected 2026-12-03,
fleet_ref restaurant-risk:NYC:50010393. Locations are ranked
worst-first (HIGH Chicago Fail and Out of Business locations follow
the NYC HIGH). PASS.

## G2. Single location with a recent closure

risk_alerts {"city":"nyc","since":"2026-12-01"} top entry:
ESTELLE'S/GANSEVOORT ROOFTOP/SAISHIN, 18 9TH AVE, Manhattan, NY
10014, alert_type CLOSURE, native "Grade N, score 61, action:
Establishment Closed by DOHMH...", 5 critical violations, inspected
2026-12-23, fleet_ref restaurant-risk:NYC:50181562. The same row
appears in direct Socrata probes of 43nn-pn8j. PASS.

## G3. Location history with a trend

location_history {"city":"austin","name":"Tian Tian Golden Palace"}
returned 5 inspections for Tian Tian Golden Palace Seafood and Dim
Sum, 10901 N Lamar Blvd Ste A1, Austin, TX 78753-3798: score 81 on
2025-06-27 (MEDIUM), 68 on 2026-04-10 (HIGH), 77 on 2026-05-01
(MEDIUM), 67 on 2026-10-22 (HIGH), 63 on 2026-11-23 (HIGH). Trend
verdict: WORSENING, computed from the actual sequence. A second
trend case, location_history {"city":"nyc","name":"GANSEVOORT"},
returned GANSEVOORT LIBERTY MARKET, 150 GREENWICH STREET,
Manhattan: score 28 (2025-01-14), 12 (2025-04-22), 44 (2026-12-08),
trend WORSENING. PASS.

## G4. Worst-first chain ranking sanity

In the G1 output the ordering is strictly worst-first: every HIGH
location (NYC grade-pending score 32, Chicago Fail, Chicago Out of
Business) precedes MEDIUM and LOW locations, and the chain verdict
line names the same worst location as the first list entry
(MCDONALD'S, 608 WEST 207 STREET). PASS.

## G5. Unknown restaurant: honest empty

inspection_search {"city":"nyc","query":"Zxqwv Nonexistent Eatery"}
returned count 0 and the verdict "No locations matched... Honest
empty result: try a shorter name fragment or another city." No
fabricated record. PASS.

## G6. Recent-failures alert query

risk_alerts {"city":"nyc","since":"2026-12-01","limit":5} returned
29 new failure, closure or high-risk alerts since 2026-12-01, most
recent first: three DOHMH closures dated 2026-12-23 (ESTELLE'S
score 61, HAMA score 67, MIKADO score 56) followed by closures dated
2026-12-17. Each alert carries alert_type, native result verbatim,
critical violation count and fleet_ref. PASS.

## G7. WRF cross-kind roster through check_roster

check_roster with roster:
["license-roster:TX-TDLR:1234567", "license-roster:CO-DORA:7654321",
"restaurant-risk:NYC:50104827", {WRF facility row with fleet_ref
"childcare:TX:998877"}]
returned summary first: total 4, checked_here 1, foreign_ref 3,
not_found 0, invalid_ref 0, high 0, medium 0, low 1. Per-row table:
the two license rows and the childcare row report FOREIGN_REF with
the owning server named (license-roster MCP server, childcare MCP
server), never dropped; the own row reports SOCIAL HOUSE CAFE,
verdict "LOW risk: Grade A, score 13, action: Violations were cited
in the following area(s).", as_of 2026-12-23, source naming dataset
43nn-pn8j with 296,214 rows. PASS.

## G8. add_to_roster validation, own and foreign

add_to_roster {"fleet_ref":"restaurant-risk:NYC:50104827"} returned
the canonical WRF row for SOCIAL HOUSE CAFE, 60 BROADWAY, Brooklyn,
NY 11249: kind location, jurisdiction NY, watch events
[grade_drop, violation_increase, status_change], latest inspection
2026-12-23, LOW, 1 critical violation.
add_to_roster {"fleet_ref":"license-roster:TX-TDLR:1234567"}
returned a clean error naming the right server: "Wrong server:
license-roster:TX-TDLR:1234567 belongs to the license-roster MCP
server." PASS.

## G9. Coverage freshness

jurisdiction_coverage returned 4 cities, 660,265 live rows: NYC
296,214 through 2026-12-23, Chicago 320,324 through 2026-12-24,
Austin 19,991 through 2026-11-24, SF 23,736 through 2026-12-24.
PASS.
