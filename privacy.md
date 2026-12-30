# Privacy — Restaurant Chain Inspection Risk MCP

Last updated December 28, 2026.

Operated by Class Action Hero. Contact: classactionherohq@proton.me
MCP endpoint: https://restaurant-risk-mcp.jzeichner.workers.dev/mcp
Registry name: app.classactionhero/restaurant-risk

## Cookies

**This server sets no cookies.** Cloudflare, which hosts the
server, may set cookies under its own policy.

## What the server receives when you call it

- **Tool-call arguments**: chain names, restaurant names or name
  fragments, zips, cities, dates for risk_alerts, and watchlist
  fleet_refs. Names and fragments you send are forwarded to the
  city's Socrata open-data endpoint as the query, because the
  server queries the inspection datasets live and holds no local
  copy.
- **Tool-call metadata**: per-tool and per-day call counts in
  aggregate (fleet ToolStats store, operator-only).
- **API key identifier, if you use a key.** Anonymous callers are
  limited to 25 tool calls per day per IP address. A free fleet API
  key raises the limit to 1,000 per day; keyed callers are counted
  by a SHA-256 hash prefix of the key. The raw key is never stored
  or logged by this server. Keys are issued at
  https://classactionhero.app/api/ .

## What the server does not do

No sale of data. No advertising or third-party trackers. Inspection
records are public records; native city grades are always shown
verbatim beside this server's HIGH / MEDIUM / LOW verdict, so the
city's own words are never replaced by the server's summary.

## Retention

Aggregate per-tool, per-day counts, and per-key-hash daily limit
counters. Queries are processed at call time against the live city
datasets. Deletion or correction requests:
classactionherohq@proton.me. Corrections to inspection records
belong to the publishing city.

## What this server's tools access

chain_report (every location of a chain, worst-first),
location_history, inspection_search, risk_alerts (new failures,
closures, and high-risk results since a date), jurisdiction_coverage,
and the WRF v1 watchlist tools add_to_roster and check_roster
(sibling-server refs report FOREIGN_REF with the owner named).

## Data sources

City health inspection open data via Socrata, queried live:
New York City (data.cityofnewyork.us 43nn-pn8j), Chicago
(data.cityofchicago.org 4ijn-s7e5), Austin
(data.austintexas.gov ecmv-9xxi), San Francisco
(data.sfgov.org tvy3-wexg). 660,265 rows total at the 2026-12-28
probe.
