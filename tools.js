// LIVE Socrata architecture: the Worker queries each city dataset at
// call time (see PREFLIGHT.md for the D1-cap justification). loadData
// returns the city config plus a coverage block (counts and latest
// inspection dates) fetched live and cached in-isolate for 15 min.

const CITIES = {
  nyc: {
    key: "nyc", city: "New York City", domain: "data.cityofnewyork.us",
    dataset: "43nn-pn8j", dataset_name: "DOHMH New York City Restaurant Inspection Results",
    nameField: "dba", idField: "camis", zipField: "zipcode",
    dateField: "inspection_date",
    select: "camis,dba,boro,building,street,zipcode,inspection_date,action,violation_code,critical_flag,score,grade,inspection_type",
  },
  chicago: {
    key: "chicago", city: "Chicago", domain: "data.cityofchicago.org",
    dataset: "4ijn-s7e5", dataset_name: "Food Inspections",
    nameField: "dba_name", idField: "license_", zipField: "zip",
    dateField: "inspection_date",
    select: "inspection_id,dba_name,aka_name,license_,facility_type,risk,address,city,zip,inspection_date,inspection_type,results,violations",
  },
  austin: {
    key: "austin", city: "Austin", domain: "data.austintexas.gov",
    dataset: "ecmv-9xxi", dataset_name: "Food Establishment Inspection Scores",
    nameField: "restaurant_name", idField: "facility_id", zipField: "zip_code",
    dateField: "inspection_date",
    select: "facility_id,restaurant_name,zip_code,inspection_date,score,address,process_description,inspectionscorecategory",
  },
  sf: {
    key: "sf", city: "San Francisco", domain: "data.sfgov.org",
    dataset: "tvy3-wexg", dataset_name: "Health Inspection Scores (2023-Present)",
    nameField: "dba", idField: "permit_number", zipField: null,
    dateField: "inspection_date",
    select: "permit_number,dba,permit_type,street_address,inspection_date,facility_rating_status,violation_count",
  },
};
const CITY_KEYS = Object.keys(CITIES);

function todayISO() { return new Date().toISOString().slice(0, 10); }

async function soda(city, params) {
  const qs = new URLSearchParams(params).toString();
  const url = `https://${city.domain}/resource/${city.dataset}.json?${qs}`;
  const res = await fetch(url, {
    headers: { "User-Agent": "restaurant-risk-mcp/1.0", Accept: "application/json" },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`Socrata ${city.key} HTTP ${res.status}`);
  return res.json();
}

async function fetchCoverage() {
  const out = {};
  for (const key of CITY_KEYS) {
    const c = CITIES[key];
    try {
      const rows = await soda(c, {
        "$select": `count(*) as n, max(${c.dateField}) as latest`,
        "$where": `${c.dateField} <= '${todayISO()}T23:59:59'`,
      });
      const r = rows[0] || {};
      out[key] = {
        city: c.city, dataset: c.dataset, dataset_name: c.dataset_name,
        domain: c.domain, rows: parseInt(r.n || "0", 10),
        latest_inspection_date: r.latest ? String(r.latest).slice(0, 10) : null,
      };
    } catch (e) {
      out[key] = { city: c.city, dataset: c.dataset, dataset_name: c.dataset_name, domain: c.domain, rows: null, latest_inspection_date: null, error: String(e.message || e) };
    }
  }
  return out;
}

let CACHE = null;
let CACHE_AT = 0;
async function loadData(env) {
  const now = Date.now();
  if (!CACHE || now - CACHE_AT > DATA_TTL_MS) {
    CACHE = { cities: CITIES, coverage: await fetchCoverage(), fetched_at: new Date().toISOString() };
    CACHE_AT = now;
  }
  return CACHE;
}
function dataBlock(data) {
  const cov = (data && data.coverage) || {};
  const total = CITY_KEYS.reduce((a, k) => a + (cov[k] && cov[k].rows ? cov[k].rows : 0), 0);
  return { mode: "live Socrata queries at call time", total_rows_all_cities: total, coverage: cov, coverage_fetched_at: data ? data.fetched_at : null };
}
async function dataBlockSafe(env) {
  try { return dataBlock(await loadData(env)); } catch { return { mode: "live Socrata queries at call time", total_rows_all_cities: 0, coverage: {} }; }
}

// --- Name normalization and chain matching (rule in PREFLIGHT.md) ---
function normalizeName(s) {
  let t = String(s || "").toUpperCase();
  t = t.replace(/['\u2019]/g, "");
  t = t.replace(/[^A-Z0-9 ]+/g, " ");
  t = t.replace(/\s+/g, " ").trim();
  t = t.replace(/\s+(#|NO|NUMBER|STORE|UNIT)?\s*\d{1,6}$/, "");
  return t.trim();
}
function chainMatches(dba, chainNorm) {
  if (!chainNorm) return false;
  const n = normalizeName(dba);
  return n.includes(chainNorm) || chainNorm.includes(n);
}
function likeTerm(raw) {
  // Socrata-side prefilter term: letters, digits and spaces only.
  return normalizeName(raw).replace(/\s+/g, " ").trim();
}
// Name prefilter clause. DBA data keeps punctuation this server's
// normalization strips (MCDONALD'S in the data vs MCDONALDS as the
// normalized query), so a plain LIKE on the full normalized name
// misses punctuated DBAs. The clause ORs the full term with a stem
// (first word, max 8 chars); the JS post-filter then enforces the
// full normalized match, so the stem only widens the prefilter.
function nameClause(city, raw) {
  const full = likeTerm(raw);
  const stem = full.split(" ")[0].slice(0, 8);
  const f = city.nameField;
  if (!full) return "1=1";
  if (stem === full) return `upper(${f}) like '%${escSoql(full)}%'`;
  return `(upper(${f}) like '%${escSoql(full)}%' OR upper(${f}) like '%${escSoql(stem)}%')`;
}
function escSoql(s) { return String(s).replace(/'/g, "''"); }

// --- Per-city native result to normalized risk -----------------------
function riskRank(v) { return v === "HIGH" ? 3 : v === "MEDIUM" ? 2 : 1; }

function nycRisk(row) {
  const action = String(row.action || "");
  const grade = String(row.grade || "").toUpperCase();
  const score = row.score === undefined || row.score === "" ? null : parseFloat(row.score);
  if (/closed by dohmh/i.test(action)) return "HIGH";
  if (grade === "C") return "HIGH";
  if (score !== null && score >= 28) return "HIGH";
  if (grade === "B") return "MEDIUM";
  if (score !== null && score >= 14) return "MEDIUM";
  if (grade === "A") return "LOW";
  if (score !== null) return "LOW";
  return "MEDIUM"; // pending grade (N, Z, P) with no score yet
}
function chicagoRisk(row) {
  const r = String(row.results || "");
  if (/^Fail$/i.test(r) || /Out of Business/i.test(r)) return "HIGH";
  if (/^Pass$/i.test(r)) return "LOW";
  return "MEDIUM"; // Pass w/ Conditions, No Entry, Not Ready, others
}
function austinRisk(row) {
  const s = parseFloat(row.score);
  if (isNaN(s)) return "MEDIUM";
  if (s < 70) return "HIGH";
  if (s < 90) return "MEDIUM";
  return "LOW";
}
function sfRisk(row) {
  const r = String(row.facility_rating_status || "");
  if (/closure/i.test(r)) return "HIGH";
  if (/^Pass$/i.test(r)) return "LOW";
  return "MEDIUM"; // Conditional Pass or any other status
}
function riskFor(cityKey, row) {
  if (cityKey === "nyc") return nycRisk(row);
  if (cityKey === "chicago") return chicagoRisk(row);
  if (cityKey === "austin") return austinRisk(row);
  return sfRisk(row);
}
function nativeResult(cityKey, row) {
  if (cityKey === "nyc") return `Grade ${row.grade || "not yet graded"}, score ${row.score === undefined ? "n/a" : row.score}, action: ${row.action || "n/a"}`;
  if (cityKey === "chicago") return `Results: ${row.results || "n/a"} (${row.risk || "risk class n/a"})`;
  if (cityKey === "austin") return `Score ${row.score === undefined ? "n/a" : Math.round(parseFloat(row.score))} of 100, category ${row.inspectionscorecategory || "n/a"}`;
  return `Facility rating status: ${row.facility_rating_status || "n/a"}`;
}
// Trend risk number: higher means worse.
function trendRisk(cityKey, row) {
  if (cityKey === "nyc") { const s = parseFloat(row.score); return isNaN(s) ? riskRank(nycRisk(row)) * 10 : s; }
  if (cityKey === "austin") { const s = parseFloat(row.score); return isNaN(s) ? riskRank(austinRisk(row)) * 10 : 100 - s; }
  return riskRank(riskFor(cityKey, row)) * 10;
}
function trendThreshold(cityKey) { return cityKey === "nyc" || cityKey === "austin" ? 5 : 10; }

function chicagoViolationCount(text) {
  if (!text) return 0;
  const m = String(text).match(/(?:^|\|\s*)\d{1,2}\.\s/g);
  return m ? m.length : (String(text).trim() ? 1 : 0);
}

function addressOf(cityKey, row) {
  if (cityKey === "nyc") return `${row.building || ""} ${row.street || ""}, ${row.boro || ""}, NY ${row.zipcode || ""}`.replace(/\s+/g, " ").trim();
  if (cityKey === "chicago") return `${row.address || ""}, ${row.city || "CHICAGO"}, IL ${row.zip || ""}`.trim();
  if (cityKey === "austin") return String(row.address || "");
  return String(row.street_address || "").replace(/\s+/g, " ").trim();
}
function nameOf(cityKey, row) {
  if (cityKey === "nyc") return row.dba;
  if (cityKey === "chicago") return row.dba_name;
  if (cityKey === "austin") return row.restaurant_name;
  return row.dba;
}
function zipOf(cityKey, row) {
  if (cityKey === "nyc") return row.zipcode || null;
  if (cityKey === "chicago") return row.zip || null;
  if (cityKey === "austin") return row.zip_code ? String(row.zip_code).slice(0, 5) : null;
  return null; // SF dataset publishes no postal code field
}

// --- WRF v1 (Watchlist Roster Format, fleet canonical: WRF.md) -------
const CITY_CODE = { nyc: "NYC", chicago: "CHI", austin: "ATX", sf: "SF" };
const CODE_CITY = { NYC: "nyc", CHI: "chicago", ATX: "austin", SF: "sf" };
const CITY_STATE = { nyc: "NY", chicago: "IL", austin: "TX", sf: "CA" };
const WRF_EVENTS = ["grade_drop", "violation_increase", "status_change"];
const SIBLING_SERVERS = { "license-roster": "license-roster MCP server", "childcare": "childcare MCP server", "restaurant-risk": "restaurant-risk MCP server (this server)" };
function fleetRefFor(cityKey, sourceId) { return `restaurant-risk:${CITY_CODE[cityKey]}:${sourceId}`; }
function wrfRowFor(loc) {
  return {
    roster_id: "cust_unassigned",
    entity: {
      kind: "location",
      fleet_ref: loc.fleet_ref,
      display_name: loc.name,
      jurisdiction: CITY_STATE[loc.city],
      attributes: {
        city: CITIES[loc.city].city, city_code: CITY_CODE[loc.city],
        source_id: loc.source_id, address: loc.address, zip: loc.zip,
        latest_inspection_date: loc.latest_inspection_date,
        native_result: loc.native_result, risk_verdict: loc.risk_verdict,
        critical_violations: loc.critical_violations, violations_count: loc.violations_count,
      },
    },
    watch: { events: WRF_EVENTS.slice(), channels: ["webhook", "email"] },
  };
}
function parseFleetRef(ref) {
  const parts = String(ref || "").split(":");
  if (parts.length < 3) return { error: `fleet_ref "${ref}" is not in the form <server>:<segment>:<id>.` };
  const server = parts[0];
  const sourceId = parts.slice(2).join(":");
  if (!SIBLING_SERVERS[server]) return { error: `fleet_ref "${ref}" names unknown server "${server}". Known servers: ${Object.keys(SIBLING_SERVERS).join(", ")}.` };
  return { server, segment: parts[1], sourceId };
}
async function lookupLocation(cityKey, sourceId) {
  const c = CITIES[cityKey];
  const rows = await soda(c, {
    "$select": c.select,
    "$where": `${c.idField}='${escSoql(sourceId)}' AND ${c.dateField} <= '${todayISO()}T23:59:59'`,
    "$order": `${c.dateField} DESC`,
    "$limit": "2000",
  });
  const locs = groupLocations(cityKey, rows);
  return locs.length ? locs[0] : null;
}

// Group raw rows into locations, each with its latest inspection.
// NYC rows are one per violation, so rows sharing camis + date are
// one inspection and their Critical flags are counted.
function groupLocations(cityKey, rows) {
  const byLoc = new Map();
  for (const row of rows) {
    const c = CITIES[cityKey];
    const locId = `${row[c.idField] || nameOf(cityKey, row)}|${addressOf(cityKey, row)}`;
    if (!byLoc.has(locId)) byLoc.set(locId, { locId, rows: [] });
    byLoc.get(locId).rows.push(row);
  }
  const locations = [];
  for (const { locId, rows: lrows } of byLoc.values()) {
    const dates = [...new Set(lrows.map((r) => String(r.inspection_date || "").slice(0, 10)))].sort();
    const latestDate = dates[dates.length - 1];
    const latestRows = lrows.filter((r) => String(r.inspection_date || "").slice(0, 10) === latestDate);
    const head = latestRows[0];
    let critical = null, violationsCount = null;
    if (cityKey === "nyc") {
      critical = latestRows.filter((r) => String(r.critical_flag || "").toLowerCase() === "critical").length;
      violationsCount = latestRows.filter((r) => r.violation_code).length;
    } else if (cityKey === "chicago") {
      violationsCount = chicagoViolationCount(head.violations);
    } else if (cityKey === "sf") {
      violationsCount = head.violation_count === undefined ? null : parseInt(head.violation_count, 10);
    }
    const sourceId = String(head[CITIES[cityKey].idField] || "");
    const loc = {
      city: cityKey,
      location_id: locId,
      source_id: sourceId,
      fleet_ref: sourceId ? fleetRefFor(cityKey, sourceId) : null,
      name: nameOf(cityKey, head),
      address: addressOf(cityKey, head),
      zip: zipOf(cityKey, head),
      latest_inspection_date: latestDate,
      native_result: nativeResult(cityKey, head),
      risk_verdict: riskFor(cityKey, head),
      critical_violations: critical,
      violations_count: violationsCount,
      inspections_on_record: dates.length,
      sample_violations: cityKey === "nyc"
        ? latestRows.filter((r) => r.violation_code).slice(0, 3).map((r) => `${r.violation_code}: ${r.violation_description || ""}`.slice(0, 180))
        : cityKey === "chicago" && head.violations ? [String(head.violations).slice(0, 400)] : [],
    };
    loc.wrf_row = loc.fleet_ref ? wrfRowFor(loc) : null;
    locations.push(loc);
  }
  locations.sort((a, b) => riskRank(b.risk_verdict) - riskRank(a.risk_verdict) || String(b.latest_inspection_date).localeCompare(String(a.latest_inspection_date)));
  return locations;
}

function coverageLine(data, cityKey) {
  const cov = data && data.coverage && data.coverage[cityKey];
  const c = CITIES[cityKey];
  return cov
    ? `${c.city} dataset ${c.dataset} (${c.dataset_name}), ${cov.rows === null ? "row count unavailable" : cov.rows.toLocaleString("en-US") + " rows"}, latest inspection ${cov.latest_inspection_date || "unknown"}`
    : `${c.city} dataset ${c.dataset} (${c.dataset_name})`;
}
function resolveCities(arg) {
  if (!arg) return CITY_KEYS.slice();
  const k = String(arg).toLowerCase().trim();
  if (k === "all") return CITY_KEYS.slice();
  if (CITIES[k]) return [k];
  const byName = CITY_KEYS.find((key) => CITIES[key].city.toLowerCase() === k);
  return byName ? [byName] : null;
}

const TOOLS = {
  chain_report: {
    title: "Chain Report (Worst-First)",
    description: "How is this restaurant chain doing on inspections, overall? Returns the operator view for one chain: a chain verdict line first, then every location found in the covered cities ranked worst-first by normalized inspection risk, with the latest native city result and critical violation counts. Use when an operator, franchisee, or food-safety consultant asks about the whole chain, not one store.",
    example: 'chain_report with {"chain":"McDonald\'s"}',
    inputSchema: { type: "object", properties: { chain: { description: "Chain name fragment, for example \"McDonald's\".", type: "string" }, city: { description: "Optional city scope: nyc, chicago, austin, sf, or all (default: all covered cities).", type: "string", enum: ["nyc", "chicago", "austin", "sf", "all"] } }, required: ["chain"] },
    outputSchema: envelopeSchema({ verdict: { type: "string" }, locations: { type: "array" } }, ["verdict", "locations"]),
    annotations: READ_ONLY,
    async run(args, data) {
      const chain = String(args.chain || "").trim();
      if (!chain) return toolError("chain is required: pass the chain or brand name, for example McDonald's.");
      const cities = resolveCities(args.city);
      if (!cities) return toolError(`Unknown city ${args.city}. Valid: nyc, chicago, austin, sf, all.`);
      const chainNorm = normalizeName(chain);
      const term = likeTerm(chain);
      const all = [];
      const notes = [];
      for (const key of cities) {
        const c = CITIES[key];
        try {
          const rows = await soda(c, {
            "$select": c.select,
            "$where": `${nameClause(c, chain)} AND ${c.dateField} <= '${todayISO()}T23:59:59'`,
            "$order": `${c.dateField} DESC`,
            "$limit": "2000",
          });
          const locs = groupLocations(key, rows).filter((l) => chainMatches(l.name, chainNorm));
          all.push(...locs);
          if (rows.length >= 2000) notes.push(`${c.city}: row cap reached, location list may be partial for very large chains.`);
        } catch (e) {
          notes.push(`${c.city}: query failed (${e.message}).`);
        }
      }
      all.sort((a, b) => riskRank(b.risk_verdict) - riskRank(a.risk_verdict) || String(b.latest_inspection_date).localeCompare(String(a.latest_inspection_date)));
      const passing = all.filter((l) => l.risk_verdict === "LOW").length;
      const pct = all.length ? Math.round((passing / all.length) * 100) : 0;
      const worst = all[0];
      const verdict = all.length
        ? `CHAIN VERDICT: ${all.length} locations of "${chain}" found across ${cities.map((k) => CITIES[k].city).join(", ")}; ${pct}% at LOW risk (passing) on their latest inspection; worst location: ${worst.name} at ${worst.address} (${CITIES[worst.city].city}, ${worst.risk_verdict}, ${worst.native_result}, inspected ${worst.latest_inspection_date}). Ranked worst-first below.`
        : `CHAIN VERDICT: no locations matching "${chain}" found in ${cities.map((k) => CITIES[k].city).join(", ")}. This is an honest empty result: the chain may operate under different DBA names, or have no locations in the covered cities.`;
      return dataResult({ verdict, chain, locations_found: all.length, percent_low_risk: all.length ? pct : null, worst_location: worst || null, locations: all.slice(0, 25), truncated: all.length > 25, notes, coverage: cities.map((k) => coverageLine(data, k)) }, data);
    },
  },
  location_history: {
    title: "Location Inspection History and Trend",
    description: "Is this restaurant getting better or worse? Returns the inspection timeline for one location (name fragment, optionally narrowed by address fragment) in one city, with a trend verdict of IMPROVING, STABLE, or WORSENING computed from the actual inspection sequence, and every native city result shown verbatim.",
    example: 'location_history with {"city":"chicago","name":"Portillo\'s","address":"100 W Ontario"}',
    inputSchema: { type: "object", properties: { city: { description: "City: nyc, chicago, austin, or sf.", type: "string", enum: ["nyc", "chicago", "austin", "sf"] }, name: { description: "Restaurant name fragment, for example \"Portillo's\".", type: "string" }, address: { description: "Optional address fragment to narrow to one location, for example \"100 W Ontario\".", type: "string" } }, required: ["city"] },
    outputSchema: envelopeSchema({ verdict: { type: "string" }, inspections: { type: "array" } }, ["verdict", "inspections"]),
    annotations: READ_ONLY,
    async run(args, data) {
      const cities = resolveCities(args.city);
      if (!cities || cities.length !== 1) return toolError("city is required and must be one of: nyc, chicago, austin, sf.");
      const key = cities[0];
      const c = CITIES[key];
      if (!args.name && !args.address) return toolError("Pass a name fragment or an address fragment to identify the location.");
      const clauses = [`${c.dateField} <= '${todayISO()}T23:59:59'`];
      if (args.name) clauses.push(nameClause(c, args.name));
      let rows;
      try {
        rows = await soda(c, { "$select": c.select, "$where": clauses.join(" AND "), "$order": `${c.dateField} DESC`, "$limit": "2000" });
      } catch (e) { return toolError(`Socrata query failed for ${c.city}: ${e.message}`); }
      if (args.address) {
        const frag = normalizeName(args.address);
        rows = rows.filter((r) => normalizeName(addressOf(key, r)).includes(frag) || String(addressOf(key, r)).toUpperCase().includes(String(args.address).toUpperCase()));
      }
      if (args.name) {
        const n = normalizeName(args.name);
        rows = rows.filter((r) => chainMatches(nameOf(key, r), n) || normalizeName(nameOf(key, r)).includes(n));
      }
      if (!rows.length) return dataResult({ verdict: `No inspections found in ${c.city} matching that name or address. Honest empty result: check the spelling, try a shorter name fragment, or try another covered city.`, city: key, inspections: [], trend: null, coverage: coverageLine(data, key) }, data);
      // Pick the single best-matching location (most rows).
      const locs = groupLocations(key, rows);
      locs.sort((a, b) => b.inspections_on_record - a.inspections_on_record);
      const loc = locs[0];
      const locRows = rows.filter((r) => `${r[c.idField] || nameOf(key, r)}|${addressOf(key, r)}` === loc.location_id);
      const byDate = new Map();
      for (const r of locRows) {
        const d = String(r.inspection_date || "").slice(0, 10);
        if (!byDate.has(d)) byDate.set(d, []);
        byDate.get(d).push(r);
      }
      const inspections = [...byDate.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([d, rs]) => {
        const head = rs[0];
        let critical = null;
        if (key === "nyc") critical = rs.filter((r) => String(r.critical_flag || "").toLowerCase() === "critical").length;
        return { date: d, native_result: nativeResult(key, head), risk_verdict: riskFor(key, head), critical_violations: critical };
      });
      let trend = "STABLE";
      let trendNote = "Risk is broadly unchanged across the recorded inspections.";
      if (inspections.length < 2) {
        trendNote = "Only one inspection on record for this location, so no trend can be computed yet.";
      } else {
        const first = trendRisk(key, locRows.filter((r) => String(r.inspection_date).slice(0, 10) === inspections[0].date)[0]);
        const last = trendRisk(key, locRows.filter((r) => String(r.inspection_date).slice(0, 10) === inspections[inspections.length - 1].date)[0]);
        const diff = last - first;
        const th = trendThreshold(key);
        if (diff <= -th) { trend = "IMPROVING"; trendNote = "Latest inspections carry meaningfully less risk than the earliest on record."; }
        else if (diff >= th) { trend = "WORSENING"; trendNote = "Latest inspections carry meaningfully more risk than the earliest on record."; }
      }
      return dataResult({ verdict: `TREND ${trend}: ${loc.name} at ${loc.address} (${c.city}) has ${inspections.length} inspections on record, latest ${loc.latest_inspection_date} at ${loc.risk_verdict} risk (${loc.native_result}). ${trendNote}`, city: key, location: loc, trend, inspections, other_matching_locations: locs.slice(1, 6).map((l) => ({ name: l.name, address: l.address, latest_inspection_date: l.latest_inspection_date, risk_verdict: l.risk_verdict })), coverage: coverageLine(data, key) }, data);
    },
  },
  inspection_search: {
    title: "Search Inspections by Name or Zip",
    description: "What is this restaurant's latest inspection result? Searches one city (or all covered cities) by name fragment or 5-digit zip code and returns each location's latest inspection with its native city result and normalized risk verdict. Use for quick lookups and to discover the exact locations a chain_report or location_history call should target. San Francisco publishes no zip field, so zip search there returns a clear notice saying so.",
    example: 'inspection_search with {"city":"nyc","query":"Shake Shack","limit":10}',
    inputSchema: { type: "object", properties: { city: { description: "City to search: nyc, chicago, austin, sf, or all.", type: "string", enum: ["nyc", "chicago", "austin", "sf", "all"] }, query: { description: "Restaurant name fragment or 5-digit ZIP code. San Francisco publishes no ZIP field, so ZIP search there returns a notice instead of results.", type: "string" }, limit: { description: "Maximum number of locations to return.", type: "number" } }, required: ["query"] },
    outputSchema: envelopeSchema({ verdict: { type: "string" }, locations: { type: "array" } }, ["verdict", "locations"]),
    annotations: READ_ONLY,
    async run(args, data) {
      const q = String(args.query || "").trim();
      if (!q) return toolError("query is required: a name fragment or a 5-digit zip code.");
      const cities = resolveCities(args.city);
      if (!cities) return toolError(`Unknown city ${args.city}. Valid: nyc, chicago, austin, sf, all.`);
      const limit = Math.min(Math.max(parseInt(args.limit || "10", 10) || 10, 1), 50);
      const isZip = /^\d{5}$/.test(q);
      const all = [];
      const notes = [];
      for (const key of cities) {
        const c = CITIES[key];
        let where;
        if (isZip) {
          if (!c.zipField) { notes.push(`${c.city}: the dataset publishes no zip field, so zip search is unavailable there; search by name instead.`); continue; }
          where = `${c.zipField} like '${escSoql(q)}%' AND ${c.dateField} <= '${todayISO()}T23:59:59'`;
        } else {
          where = `${nameClause(c, q)} AND ${c.dateField} <= '${todayISO()}T23:59:59'`;
        }
        try {
          const rows = await soda(c, { "$select": c.select, "$where": where, "$order": `${c.dateField} DESC`, "$limit": "1000" });
          let locs = groupLocations(key, rows);
          if (!isZip) { const n = normalizeName(q); locs = locs.filter((l) => chainMatches(l.name, n) || normalizeName(l.name).includes(n)); }
          all.push(...locs);
        } catch (e) { notes.push(`${c.city}: query failed (${e.message}).`); }
      }
      all.sort((a, b) => riskRank(b.risk_verdict) - riskRank(a.risk_verdict) || String(b.latest_inspection_date).localeCompare(String(a.latest_inspection_date)));
      return dataResult({ verdict: all.length ? `${all.length} locations matched "${q}" across ${cities.map((k) => CITIES[k].city).join(", ")}; showing ${Math.min(limit, all.length)} latest inspections, worst-first.` : `No locations matched "${q}" in ${cities.map((k) => CITIES[k].city).join(", ")}. Honest empty result: try a shorter name fragment or another city.`, query: q, count: all.length, locations: all.slice(0, limit), notes, coverage: cities.map((k) => coverageLine(data, k)) }, data);
    },
  },
  risk_alerts: {
    title: "Risk Alerts Since a Date",
    description: "What went wrong since this date — failures, closures, high-risk results? Lists new inspection failures, closures, and high-risk results since a given date, for one city or for one chain across all covered cities, with native city results verbatim. This is the alert shape an operator subscribes to; use it for monitoring, weekly risk reviews, and pre-audit sweeps.",
    example: 'risk_alerts with {"city":"nyc","since":"2026-12-01"}',
    inputSchema: { type: "object", properties: { city: { description: "City scope: nyc, chicago, austin, sf, or all. Pass city or chain.", type: "string", enum: ["nyc", "chicago", "austin", "sf", "all"] }, chain: { description: "Chain name fragment to alert on across all covered cities. Pass city or chain.", type: "string" }, since: { description: "Start date (YYYY-MM-DD); only failures, closures, and high-risk results on or after this date are returned.", type: "string" }, limit: { description: "Maximum number of alerts to return.", type: "number" } }, required: [] },
    outputSchema: envelopeSchema({ verdict: { type: "string" }, alerts: { type: "array" } }, ["verdict", "alerts"]),
    annotations: READ_ONLY,
    async run(args, data) {
      const since = /^\d{4}-\d{2}-\d{2}$/.test(String(args.since || "")) ? String(args.since) : new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
      const cities = resolveCities(args.city);
      if (!cities) return toolError(`Unknown city ${args.city}. Valid: nyc, chicago, austin, sf, all.`);
      const limit = Math.min(Math.max(parseInt(args.limit || "25", 10) || 25, 1), 100);
      const chainNorm = args.chain ? normalizeName(args.chain) : null;
      const failClauses = {
        nyc: `(upper(action) like '%CLOSED BY DOHMH%' OR grade='C')`,
        chicago: `(results='Fail' OR results='Out of Business')`,
        austin: `score < 70`,
        sf: `(facility_rating_status='Closure' OR facility_rating_status='Conditional Pass')`,
      };
      const alerts = [];
      const notes = [];
      for (const key of cities) {
        const c = CITIES[key];
        const clauses = [`${c.dateField} >= '${since}T00:00:00'`, `${c.dateField} <= '${todayISO()}T23:59:59'`, failClauses[key]];
        if (chainNorm) clauses.push(nameClause(c, args.chain));
        try {
          const rows = await soda(c, { "$select": c.select, "$where": clauses.join(" AND "), "$order": `${c.dateField} DESC`, "$limit": "1000" });
          let locs = groupLocations(key, rows);
          if (chainNorm) locs = locs.filter((l) => chainMatches(l.name, chainNorm));
          for (const l of locs) {
            l.alert_type = key === "sf" && /conditional/i.test(l.native_result) ? "CONDITIONAL PASS" : key === "austin" ? "FAILING SCORE" : /closed|closure|out of business/i.test(l.native_result) ? "CLOSURE" : "FAILURE";
          }
          alerts.push(...locs);
        } catch (e) { notes.push(`${c.city}: query failed (${e.message}).`); }
      }
      alerts.sort((a, b) => String(b.latest_inspection_date).localeCompare(String(a.latest_inspection_date)));
      const scope = args.chain ? `chain "${args.chain}"` : cities.map((k) => CITIES[k].city).join(", ");
      return dataResult({ verdict: alerts.length ? `${alerts.length} new failure, closure or high-risk alerts since ${since} for ${scope}, most recent first. Worst offenders and closures are the operator action list.` : `No new failures, closures or high-risk results since ${since} for ${scope}. That is a clean window on the published data, not a guarantee: check jurisdiction_coverage for how current each city dataset is.`, since, scope, alert_count: alerts.length, alerts: alerts.slice(0, limit), notes, coverage: cities.map((k) => coverageLine(data, k)) }, data);
    },
  },
  add_to_roster: {
    title: "Add to Roster (WRF)",
    description: "Start watching this restaurant location for changes. Validates one fleet_ref against this server's live data and returns its canonical Watchlist Roster Format (WRF v1) row, ready to save into a roster and re-check with check_roster — the watch covers grade drops, violation increases, and status changes. A fleet_ref for a sibling server (license-roster or childcare) returns a clean error naming the right server.",
    example: 'add_to_roster with {"fleet_ref":"restaurant-risk:NYC:50104827"}',
    inputSchema: { type: "object", properties: { fleet_ref: { description: "The location's fleet_ref, for example \"restaurant-risk:NYC:50104827\". A ref owned by a sibling server returns an error naming the right server.", type: "string" } }, required: ["fleet_ref"] },
    outputSchema: envelopeSchema({ verdict: { type: "string" }, wrf_row: { type: "object" } }, ["verdict", "wrf_row"]),
    annotations: READ_ONLY,
    async run(args, data) {
      const ref = String(args.fleet_ref || "").trim();
      if (!ref) return toolError("fleet_ref is required, in the form restaurant-risk:<CITY>:<source_id>, for example restaurant-risk:NYC:50104827.");
      const parsed = parseFleetRef(ref);
      if (parsed.error) return toolError(parsed.error);
      if (parsed.server !== "restaurant-risk") return toolError(`Wrong server: ${ref} belongs to the ${SIBLING_SERVERS[parsed.server]}. Add it to a roster there; this server only validates restaurant-risk refs.`);
      const cityKey = CODE_CITY[String(parsed.segment || "").toUpperCase()];
      if (!cityKey) return toolError(`Unknown city code "${parsed.segment}" in ${ref}. Valid city codes: NYC, CHI, ATX, SF.`);
      let loc = null;
      try { loc = await lookupLocation(cityKey, parsed.sourceId); } catch (e) { return toolError(`Lookup failed for ${ref}: ${e.message}`); }
      if (!loc) return toolError(`No location with source id ${parsed.sourceId} exists in the ${CITIES[cityKey].city} dataset (${CITIES[cityKey].dataset}). The ref is well formed but not found; check the id or search with inspection_search.`);
      return dataResult({ verdict: `ROSTER ROW READY: ${loc.name} at ${loc.address} (${CITIES[cityKey].city}), latest inspection ${loc.latest_inspection_date} at ${loc.risk_verdict} risk (${loc.native_result}). Watch events for this server: ${WRF_EVENTS.join(", ")}. Set roster_id to the customer id before saving.`, fleet_ref: loc.fleet_ref, wrf_row: loc.wrf_row, location: loc, coverage: coverageLine(data, cityKey) }, data);
    },
  },
  check_roster: {
    title: "Check Roster (WRF Verdict Table)",
    description: "Has anything on my restaurant watch roster changed? Pass an array of WRF rows or plain fleet_ref strings and get summary counts first, then one verdict row per entry with fleet_ref, display_name, verdict, as_of, and source. A location's verdict is its latest inspection verdict: normalized risk level plus the native city grade verbatim. Rows owned by a sibling server are reported as FOREIGN_REF with the owning server named, never dropped.",
    example: 'check_roster with {"roster":["restaurant-risk:NYC:50104827","license-roster:TX-TDLR:1234567"]}',
    inputSchema: { type: "object", properties: { roster: { description: "Array of WRF roster rows (objects) or plain fleet_ref strings. Rows owned by sibling servers report FOREIGN_REF and are never dropped.", type: "array", items: { type: ["string", "object"] } } }, required: ["roster"] },
    outputSchema: envelopeSchema({ verdict: { type: "string" }, summary: { type: "object" }, rows: { type: "array" } }, ["verdict", "summary", "rows"]),
    annotations: READ_ONLY,
    async run(args, data) {
      const roster = Array.isArray(args.roster) ? args.roster : null;
      if (!roster) return toolError("roster is required: an array of WRF rows or fleet_ref strings.");
      if (roster.length > 50) return toolError("Roster too large for one check: 50 entries max per call. Split the roster and check in batches.");
      const rows = [];
      const summary = { total: roster.length, checked_here: 0, foreign_ref: 0, not_found: 0, invalid_ref: 0, high: 0, medium: 0, low: 0 };
      for (const item of roster) {
        const ref = typeof item === "string" ? item : (item && item.entity && item.entity.fleet_ref) || (item && item.fleet_ref) || "";
        const displayFromRow = item && item.entity ? item.entity.display_name : null;
        const parsed = parseFleetRef(ref);
        if (parsed.error) { summary.invalid_ref += 1; rows.push({ fleet_ref: ref || null, display_name: displayFromRow || null, verdict: "INVALID_REF", as_of: null, source: parsed.error }); continue; }
        if (parsed.server !== "restaurant-risk") {
          summary.foreign_ref += 1;
          rows.push({ fleet_ref: ref, display_name: displayFromRow || null, verdict: "FOREIGN_REF", as_of: null, source: `Owned by the ${SIBLING_SERVERS[parsed.server]}; check this row there with the same roster. Not dropped.` });
          continue;
        }
        const cityKey = CODE_CITY[String(parsed.segment || "").toUpperCase()];
        if (!cityKey) { summary.invalid_ref += 1; rows.push({ fleet_ref: ref, display_name: displayFromRow || null, verdict: "INVALID_REF", as_of: null, source: `Unknown city code "${parsed.segment}". Valid: NYC, CHI, ATX, SF.` }); continue; }
        let loc = null;
        try { loc = await lookupLocation(cityKey, parsed.sourceId); } catch (e) { loc = null; }
        if (!loc) { summary.not_found += 1; rows.push({ fleet_ref: ref, display_name: displayFromRow || null, verdict: "NOT_FOUND", as_of: null, source: coverageLine(data, cityKey) }); continue; }
        summary.checked_here += 1;
        if (loc.risk_verdict === "HIGH") summary.high += 1; else if (loc.risk_verdict === "MEDIUM") summary.medium += 1; else summary.low += 1;
        rows.push({ fleet_ref: loc.fleet_ref, display_name: loc.name, verdict: `${loc.risk_verdict} risk: ${loc.native_result}`, as_of: loc.latest_inspection_date, source: coverageLine(data, cityKey) });
      }
      const verdict = `ROSTER CHECK: ${summary.total} rows: ${summary.checked_here} checked here (${summary.high} HIGH, ${summary.medium} MEDIUM, ${summary.low} LOW), ${summary.foreign_ref} FOREIGN_REF (owned by sibling servers, named per row), ${summary.not_found} NOT_FOUND, ${summary.invalid_ref} INVALID_REF. Summary first, per-row verdict table below.`;
      return dataResult({ verdict, summary, rows }, data);
    },
  },
  jurisdiction_coverage: {
    title: "Jurisdiction Coverage",
    description: "Which cities does this cover, and how fresh is each one? Reports exactly which cities and datasets this server covers, with live row counts and the latest inspection date in each dataset, fetched from Socrata at call time. Call before trusting any result, to judge freshness per city, or when an operator asks which markets are covered and which are not.",
    example: 'jurisdiction_coverage with {}',
    inputSchema: { type: "object", properties: {} },
    outputSchema: envelopeSchema({ verdict: { type: "string" }, jurisdictions: { type: "array" } }, ["verdict", "jurisdictions"]),
    annotations: READ_ONLY,
    async run(args, data) {
      const jurisdictions = CITY_KEYS.map((k) => {
        const cov = (data.coverage || {})[k] || {};
        const c = CITIES[k];
        return { city_key: k, city: c.city, dataset_id: c.dataset, dataset_name: c.dataset_name, domain: c.domain, rows: cov.rows === undefined ? null : cov.rows, latest_inspection_date: cov.latest_inspection_date || null, native_system: k === "nyc" ? "Letter grades A/B/C with point scores" : k === "chicago" ? "Pass, Pass w/ Conditions, Fail, plus risk class 1 to 3" : k === "austin" ? "Numeric score 0 to 100, 70 is the passing floor" : "Placard status: Pass, Conditional Pass, Closure", zip_search: !!c.zipField };
      });
      const total = jurisdictions.reduce((a, j) => a + (j.rows || 0), 0);
      const freshest = jurisdictions.filter((j) => j.latest_inspection_date).sort((a, b) => String(b.latest_inspection_date).localeCompare(String(a.latest_inspection_date)))[0];
      return dataResult({ verdict: `Coverage: ${jurisdictions.length} cities, ${total.toLocaleString("en-US")} live inspection rows total. Freshest dataset: ${freshest ? freshest.city + " through " + freshest.latest_inspection_date : "unknown"}. Boston and other metros are not covered in v1; each city dataset and its latest date is listed below and rides on every other tool's payload.`, jurisdictions, total_rows: total, not_covered_note: "Boston publishes on CKAN, not Socrata, and is a v2 addition. Cities without open Socrata inspection data cannot be covered by this server.", coverage_fetched_at: data.fetched_at }, data);
    },
  },
};
