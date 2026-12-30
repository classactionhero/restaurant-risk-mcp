# STATUS: Restaurant Chain Inspection Risk MCP (07-restaurant-risk)

Updated: 2026-12-28. State: LIVE, verified ALL PASS, registry published.

## Live

- MCP endpoint: https://restaurant-risk-mcp.jzeichner.workers.dev/mcp
- Human page: https://restaurant-risk-mcp.jzeichner.workers.dev/
- Registry: app.classactionhero/restaurant-risk v1.0.0, status
  active (read back 2026-12-28, registry-readback.json saved here).

## Tools (7)

chain_report, location_history, inspection_search, risk_alerts,
jurisdiction_coverage, plus the WRF roster tools add_to_roster and
check_roster.

## Cities and counts (live probe 2026-12-28, refresh.py)

NYC 43nn-pn8j 296,214 rows, latest 2026-12-23. Chicago 4ijn-s7e5
320,324 rows, latest 2026-12-24. Austin ecmv-9xxi 19,991 rows,
latest 2026-11-24. SF tvy3-wexg 23,736 rows (date-capped), latest
2026-12-24. Total 660,265 live rows, queried from Socrata at call
time, no D1 (justification in PREFLIGHT.md).

## Golden and verify

- GOLDEN.md: 9 cases, all PASS against real data, including the
  cross-city McDonald's chain (567 locations, 69% LOW, worst
  MCDONALD'S 608 WEST 207 STREET, NYC, HIGH, score 32), the
  ESTELLE'S DOHMH closure (2026-12-23, score 61), the Tian Tian
  Golden Palace WORSENING trend (81 to 63), an honest-empty unknown
  search, 29 NYC alerts since 2026-12-01, and the WRF cross-kind
  roster (G7).
- Verify: RESULT: ALL PASS (verify-last.txt), run twice, including
  after the final redeploy. Transport note: the shared
  _chassis-verify.py uses urllib, which truncates workers.dev
  response bodies from this VM (IncompleteRead, even on 7 KB
  bodies; curl and requests read the same responses fully).
  run_verify.py runs the chassis checks unchanged over a
  requests-based urlopen shim. The server is not the failure; the
  VM urllib path is.

## WRF status

Implemented in full: fleet_ref restaurant-risk:<CITY>:<source_id>
(NYC, CHI, ATX, SF); fleet_ref and wrf_row on every location
result; capability events grade_drop, violation_increase,
status_change (declared in server.json within the registry's
100-character description limit, and in full in the server card
and llms.txt); add_to_roster validates refs and names the right
server for foreign refs; check_roster returns summary counts
first, then the per-row verdict table with FOREIGN_REF rows for
sibling servers, never dropped. wrf_adapter.py ran on real data:
wrf-sample.json holds 4 real current locations, one per city
(SOCIAL HOUSE CAFE NYC:50104827, WALGREENS #259 CHI:18444, Tiny
Grocer Hyde Park ATX:12398720, ANDYTOWN COFFEE ROASTERS SF:90873).
Push delivery rides the fleet alerts worker per
ALERTS-INTEGRATION.md (webhook live-capable today; email blocked
on the fleet Brevo authorized-IP step, an owner dashboard action).

## Registry

Published 2026-12-28 via mcp-publisher (DNS login,
classactionhero.app; the publisher takes the hex key in key.hex,
not key.pem). First publish attempt failed 422: registry caps
description at 100 characters. server.json description was
shortened to 95 characters and the publish succeeded; the full
WRF wording lives in the server card, llms.txt and README.

## Deploy notes

- First deploy: python3 deploy.py (clean).
- Redeploys need SKIP_MIGRATIONS=1 python3 deploy.py: Cloudflare
  rejects re-applying the ToolStats new-sqlite-class migration on
  an existing script (error 10074). deploy.py here is patched to
  make the migration conditional on that env var; first-deploy
  behavior is unchanged.
- One deploy attempt failed with a remote disconnect (VM egress
  flake) and succeeded on retry. No server-side issue.

## Blockers and open items

- Email alert delivery: fleet-level Brevo authorized-IP step is
  the owner's (documented in ALERTS-INTEGRATION.md). Webhook alerts
  are live-capable. Not a blocker for the MCP itself.
- Boston (CKAN) is the planned v2 city; skipped in v1 by design
  (see PREFLIGHT.md).
- Chicago violations_count is parsed from the free-text violations
  field and can undercount multi-part citations; NYC critical
  counts and SF violation_count are the cities' own fields.
  Austin and SF publish no critical-violation split, so
  critical_violations is null there, never invented.
- Chain matching limits (DBA variants, LLC filings, generic-word
  over-match) are documented in PREFLIGHT.md; raw DBAs are always
  shown verbatim.

## Monetization

monetization/PRICING.md (Operator $79/mo per brand under
FoodSafe's $99 tier, Consultant $249/mo, per-location math),
MARKETPLACES.md (API.market + MCPize copy, staged, no submissions
made by this build), LICENSE-OFFER.md ($499/mo B2B license draft
for regional franchise groups, staged only, NO sends).

## Kill criterion and first dollar

Kill criterion: no operator license interest and under 200
external calls in 60 days moves this server to maintenance only.
First dollar deadline: 2027-01-31.

Chassis: 1.1.1 (fleet single-source, adopted 2026-12-28, missing-items WS2; pointers + key rollup + skills serving + /privacy live, golden verify ALL PASS post-deploy).
