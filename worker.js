// restaurant-risk — Restaurant Chain Inspection Risk MCP server (fleet chassis v1.1.1).
//
// Model Context Protocol server over Streamable HTTP (JSON-RPC 2.0),
// implemented with no dependencies so it runs as a plain Cloudflare
// Worker module. Chassis forked from granary-mcp / cah-mcp (the proven
// fleet pattern), with the milk-program Lane 2 key funnel built in.
//
// Routes:
//   POST / or /mcp                  MCP JSON-RPC endpoint
//   GET  / or /mcp                  JSON index (with live data block)
//   GET  /health                    liveness
//   GET  /llms.txt                  plain-text server summary for agents
//   GET  /server-card, /mcp/server-card
//                                   SEP-2127 MCP Server Card
//   GET  /.well-known/ai-catalog.json
//                                   AI Catalog entry pointing at the card
//   GET  /.well-known/glama.json   Glama ownership file
//   GET  /.well-known/skills/index.json,
//        /.well-known/agent-skills/index.json
//                                   Agent Skills discovery index (v0.2.0)
//   GET  /.well-known/skills/<name>/SKILL.md (and agent-skills twin)
//                                   skill payload the index points at
//   GET  /admin/tool-stats         ToolStats DO read (X-Admin-Secret)
//   GET  /trust                     trust page (live data + golden sample)
//   GET  /robots.txt, /sitemap.xml  crawler directives + public-page map
//   GET  /.well-known/mcp/server-card.json
//                                   well-known server card (static
//                                   Smithery-format card when the
//                                   server's config stamps one, else
//                                   the live SEP-2127 card)
//   GET  /receipts/{id}             receipt lookup (requester key or admin)
//   POST /receipts/verify           verify a held receipt (unauthenticated)
//   GET  /.well-known/receipt-keys.json
//                                   receipt signing keys (receipts servers)
//
// KEY FUNNEL (fleet-shared): every tools/call resolves an optional
// Bearer key against the shared fleet key store (the cah-api-tiers
// worker's GET /v1/usage on its workers.dev host; a Worker fetching
// another Worker's custom domain on the same zone does not reliably
// reach it, verified 2026-12-12). Any verified tier, free included,
// makes the caller keyed. Invalid or unreachable store = anonymous,
// fail soft, never an outage. Daily caps on tools/call ONLY:
// anonymous 25 per IP per PT day, keyed 1,000 per key-hash per PT day
// (SHA-256 prefix; the raw key is never stored or logged). Buckets are
// per-isolate in-memory: a funnel nudge, not a hard billing gate.
// initialize / tools/list / ping are never capped.
//
// Every data result carries the source line as a second text block.
// Error results carry NO structuredContent (an error payload cannot
// satisfy a tool's outputSchema; strict validators would reject the
// error itself). No em dashes in any user-facing string.

// Fleet chassis version. Reported on /health, the GET index,
// /admin/tool-stats and llms.txt, so "which chassis is live where" is
// a fact read from the server, never a guess from a ledger.
// v1.1.0 (2026-12-28, synergy audit BUILD-NOW #1): cross-server
// pointer engine (one pointer max, adjacency or cap-hit only, never
// on paid-tier results, no extra upstream call to decide it) +
// pointer_fired counters + per-key-hash usage counting in ToolStats
// for the cross-server key rollup. See
// mcp-fleet/synergies-2026-12-28/specs/cross-pointer-and-fleet-key.md
// v1.2.2 (2026-12-29): MCP-advertised surface reduced to tools only.
// initialize no longer advertises the resources capability or the
// SEP-2640 skills extension, and resources/*, prompts/* and skills/*
// over MCP return method-not-found, matching the shape Anthropic's
// Connectors Directory reader approved on the non-chassis servers
// (CAH, UK Companies). The directory reader failed all 10 chassis
// servers with "couldn't read everything that your server lists"
// while the tools themselves measured clean; see
// mcp-fleet/claude-submissions-2026-12-29/NEEDS-CHANGES-DIAGNOSIS.md.
// Skills are still published over HTTP at /.well-known/skills/
// (the skills.sh surface, unchanged). If the skills extension is
// ever re-advertised over MCP, first make skills/list return the
// sha256:-prefixed digest format the well-known index uses and
// implement resources/templates/list (empty list) under any
// declared resources capability.
// v1.2.3 (2026-12-30, CTR program W1): agent measurement in the
// ToolStats DO. initialize events carry a privacy-preserving agent
// fingerprint (SHA-256 over clientInfo name+version +
// protocolVersion + key-id-or-IP-/24; no raw IPs stored, ever),
// tools/list and tools/call events join to sessions (Mcp-Session-Id
// when the client sends one, else a hash of IP /24 + presented-key
// hash + user-agent), and GET /admin/tool-stats gains an `agents`
// block: initialize events, unique fingerprints, tools/list events,
// first-call and repeat-call sessions, payoff sessions, keyed
// sessions, per-client-family counts. Known crawler/inspector
// clients (fleet-health, ctr-program-probe, glama, registry,
// validator patterns) are bucketed `crawler` and excluded from the
// agent metrics. Spec: mcp-fleet/agent-ctr-2026-12-30/MEASUREMENT.md.
// Tool behavior is unchanged: measurement is awaited but
// fail-silent, and no response byte depends on it.
// v1.2.4 (2026-12-30, SEO pass): head layer only. /trust gains a
// task-language title + meta description + canonical + JSON-LD from
// config seo_title/seo_description; new GET routes /robots.txt
// (content-signals preamble preserved + allow-all + sitemap),
// /sitemap.xml, and /.well-known/mcp/server-card.json (static
// Smithery-format card when config stamps one, else the live
// SEP-2127 card). No tool, price, cap or data behavior changed.
// v1.2.5 (2026-12-30, CTR program W4 funnel pilot, config-gated):
// funnel responses per mcp-fleet/agent-ctr-2026-12-30/FUNNEL.md,
// live first on Commerce Verify. When a server's config carries a
// "funnel" block: (1) an anonymous cap hit returns a normal
// (isError: false) structured envelope — status cap_reached, the
// limit, a bounded honest taste from the tools module's optional
// funnelTaste(data, tool) hook (counts / verdict class / standing
// summary only, never records, never fabricated; once per caller
// per day, later hits get the short form), a machine-readable
// next_step an agent can execute, and the paid_path from config —
// instead of the plain error text; the receipt still writes for
// the denied call and rides in _meta as usual. (2) A tool declaring
// keyRequired answers keyless callers with the same envelope
// family at status key_required (no Commerce Verify tool is keyed
// today; the branch is harness-verified). (3) A tool may declare
// routeError(args, message) returning {tool, why, with}; when it
// returns one, the error result gains that object as a second text
// block (the {error, try_instead} shape) and in _meta.try_instead
// (error results still carry NO structuredContent, per the header
// rule). (4) Successful results from config "hero_tools" gain the
// _meta.fleet state footer {keyed, calls_today_scope,
// sibling_hint?}. Servers without a funnel block keep the exact
// pre-v1.2.5 behavior in every path. No tier, cap, or price change.
// v1.2.6 (2026-12-30, surface-pruning pass, craft study L8): a
// client may connect with ?profile=lite (or the header
// X-MCP-Profile: lite) to receive only the server's lite tool set
// (config.json "lite_tools": hero/verdict tools plus discovery).
// No profile requested, or no lite set stamped, = the full surface,
// byte-identical to pre-v1.2.6 behavior in every path. tools/call
// for a tool outside the lite set answers -32602, the same shape
// as an unknown tool. No tier, cap, or price change.
const CHASSIS_VERSION = "1.2.6";

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0]; // latest supported

// === FLEET CHASSIS CONFIG (per-server, stamped by build.py) =========
// CONFIG-BEGIN
// slug, name, hostname, tools module placeholder, data config live in config.json
// CONFIG-END
const SERVER_INFO = {
  name: "restaurant-risk-mcp",
  version: "1.0.0",
  title: "Restaurant Chain Inspection Risk",
  websiteUrl: "https://restaurant-risk-mcp.jzeichner.workers.dev/",
};
const REGISTRY_NAME = "app.classactionhero/restaurant-risk";
const SOURCE = "City open data via Socrata (NYC DOHMH, Chicago, Austin, San Francisco)";
const HUMAN_URL = "https://restaurant-risk-mcp.jzeichner.workers.dev/";
const MCP_ENDPOINT = "https://restaurant-risk-mcp.jzeichner.workers.dev/mcp";
const SOURCE_LINE = "Source: Live city open data via the Socrata SODA API, queried at call time with no key: NYC DOHMH Restaurant Inspection Results (data.cityofnewyork.us, 43nn-pn8j), Chicago Food Inspections (data.cityofchicago.org, 4ijn-s7e5), Austin Food Establishment Inspection Scores (data.austintexas.gov, ecmv-9xxi), San Francisco Health Inspection Scores 2023-Present (data.sfgov.org, tvy3-wexg). Native city grades and results are always shown verbatim beside the normalized risk verdict.";
const INSTRUCTIONS = "Use this server for the operator view of restaurant inspection risk across New York City, Chicago, Austin and San Francisco. Call chain_report for every location of a chain ranked worst-first with a chain verdict, location_history for one location's timeline and trend, inspection_search for name or zip lookups, risk_alerts for new failures and closures since a date, and jurisdiction_coverage for live dataset counts and freshness. Native city grades are always shown verbatim; the HIGH, MEDIUM, LOW verdict is a normalization layered on top, never a replacement.";
const CARD_DESCRIPTION = "Operator-grade restaurant inspection risk for multi-location chains across NYC, Chicago, Austin and San Francisco: every location of a chain ranked worst-first, native city grades verbatim, critical violations flagged, per-location trends, and failure and closure alerts since any date, from live Socrata city open data. WRF v1 watchlists: fleet_ref restaurant-risk:<CITY>:<source_id> (NYC, CHI, ATX, SF), capability events grade_drop, violation_increase, status_change, roster tools add_to_roster and check_roster.";
// SEP-2127 conformance (2026-12-30): the server card's description
// is capped at 100 chars by the normative schema, so the card uses
// this short description (config.json "card_description" — the
// server's Official Registry description, verbatim) and falls back
// to CARD_DESCRIPTION when a server has not stamped one.
const CARD_SHORT_DESCRIPTION = "Restaurant chain inspection risk: worst-first locations, native grades, alerts, WRF v1 rosters.";
// Search/answer-engine head layer (SEO pass 2026-12-30, chassis
// v1.2.4): per-server task-language title + meta description for the
// one HTML page this server serves (/trust), stamped by build.py
// from config.json "seo_title" / "seo_description" (empty = fall
// back to the server title / card description). WELLKNOWN_CARD is
// the static Smithery-format server card stamped from config
// "wellknown_card_file" (null = serve the live SEP-2127 card at the
// well-known path instead).
const SEO_TITLE = "Restaurant inspection scores and risk by chain and city — Restaurant Risk";
const SEO_DESCRIPTION = "How is this restaurant chain doing on inspections, overall? Inspection results and normalized risk verdicts for restaurants in New York City, Chicago, Austin and San Francisco, with trend history and alerts for operators.";
const WELLKNOWN_CARD = null;
// robots.txt: Cloudflare's content-signals reservation preamble
// (the text the platform served for /robots.txt before the worker
// owned the route; preserved verbatim) plus an explicit allow-all
// group and the sitemap pointer, appended in robotsTxt().
const ROBOTS_PREAMBLE = `# As a condition of accessing this website, you agree to abide by the following
# content signals:

# (a)  If a content-signal = yes, you may collect content for the corresponding
#      use.
# (b)  If a content-signal = no, you may not collect content for the
#      corresponding use.
# (c)  If the website operator does not include a content signal for a
#      corresponding use, the website operator neither grants nor restricts
#      permission via content signal with respect to the corresponding use.

# The content signals and their meanings are:

# search:   building a search index and providing search results (e.g., returning
#           hyperlinks and short excerpts from your website's contents). Search does not
#           include providing AI-generated search summaries.
# ai-input: inputting content into one or more AI models (e.g., retrieval
#           augmented generation, grounding, or other real-time taking of content for
#           generative AI search answers).
# ai-train: training or fine-tuning AI models.

# ANY RESTRICTIONS EXPRESSED VIA CONTENT SIGNALS ARE EXPRESS RESERVATIONS OF
# RIGHTS UNDER ARTICLE 4 OF THE EUROPEAN UNION DIRECTIVE 2019/790 ON COPYRIGHT
# AND RELATED RIGHTS IN THE DIGITAL SINGLE MARKET.`;
function robotsTxt() {
  return ROBOTS_PREAMBLE +
    "\n\nUser-agent: *\nAllow: /\n\nSitemap: https://restaurant-risk-mcp.jzeichner.workers.dev/sitemap.xml\n";
}
function sitemapXml() {
  const paths = ["/", "/trust", "/llms.txt", "/server-card"];
  if (PRIVACY) paths.push("/privacy");
  const rows = paths.map((p) =>
    `  <url><loc>https://restaurant-risk-mcp.jzeichner.workers.dev${p}</loc></url>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows}\n</urlset>\n`;
}
function trustJsonLd() {
  return JSON.stringify({
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: SERVER_INFO.title,
    description: SEO_DESCRIPTION || CARD_DESCRIPTION,
    url: "https://restaurant-risk-mcp.jzeichner.workers.dev/",
    applicationCategory: "BusinessApplication",
    operatingSystem: "Any (MCP client)",
    publisher: {
      "@type": "Organization",
      name: "Class Action Hero",
      url: "https://classactionhero.app",
    },
  });
}
// Cross-server pointers for THIS server (stamped from config.json
// "pointers" by build.py; empty array = no pointers, the default).
// Entry: {sibling_slug, sibling_name, sibling_host, trigger_tools[],
// triggers: ["adjacency"|"cap"], condition: {field, op, value},
// line_template}. line_template may use {field} placeholders read
// from the result payload and {sibling} for the sibling slug.
const POINTERS = [{"sibling_slug": "nutrition", "trigger_tools": ["get_chain_risk", "search_restaurants"], "triggers": ["adjacency", "cap"], "condition": {"field": "is_chain", "op": "eq", "value": true}, "line_template": "nutrition has menu and allergen verdicts for this chain. Source: Fleet directory https://classactionhero.app/api/", "cap_line": "nutrition covers menu and allergen verdicts for named chains. Source: Fleet directory https://classactionhero.app/api/"}];
// Funnel responses (chassis v1.2.5, CTR program W4; stamped by
// build.py from config.json "funnel": {taste_mode, hero_tools: [],
// paid_path: {summary, url} | null}; null = funnel off, the
// default for every server that does not opt in).
const FUNNEL = null;
// Lite tool set for the ?profile=lite surface (chassis v1.2.6;
// stamped by build.py from config.json "lite_tools": an array of
// tool names, or null = no lite profile on this server).
const LITE_TOOLS = ["chain_report", "location_history", "inspection_search", "risk_alerts"];
// Agent Skills served by this server (SEP-2640, stamped by build.py
// from config.json "skills": [{name, description, content}]).
const SKILLS = [{"name": "restaurant-inspection-risk", "description": "Use when a multi-location operator, franchisee, or diner-facing product needs inspection risk across restaurant locations. Teaches the canonical flow: free taste on one location, the $29 location-pack risk report, roster enrollment in WRF for chains, and alerts on new inspections. Magnet pattern: report on the buyer's 3 worst locations.", "content": "---\nname: restaurant-inspection-risk\ndescription: Use when a multi-location operator, franchisee, or diner-facing product needs inspection risk across restaurant locations. Teaches the canonical flow: free taste on one location, the $29 location-pack risk report, roster enrollment in WRF for chains, and alerts on new inspections. Magnet pattern: report on the buyer's 3 worst locations.\n---\n\n## What the skill teaches\n\nWhen the unit is a chain or portfolio, not one restaurant; that inspection schemas differ per city and the server normalizes them, so grades are comparable only inside the server's normalization, which the answer must credit.\n\n## Canonical call sequence\n\n1) Location or chain resolution. 2) Free taste report (1 location). 3) $29 pack / Pro (10 locations) / Team / $499 operator license with batch + alerts. 4) WRF roster for ongoing watch.\n\n## Presentation rules (skill body)\n\nRisk verdict first per location (grade trend, repeat violations, last inspection date, city source). eat_here_verdict (with Nutrition) consumes this server's output; present joined answers with per-leg freshness.\n\n## Serving notes (SEP-2640)\n\n- At publish, this spec becomes a single-file `SKILL.md` (frontmatter `name` = `restaurant-inspection-risk`, description above, body = teaches + sequence + presentation) served at `skill://restaurant-inspection-risk/SKILL.md`.\n- Server advertises `io.modelcontextprotocol/skills` under `capabilities.extensions` alongside `resources`; `skills/list` and `skills/get` return the manifest (SHA-256 + size per file); files served via `resources/read`.\n- Keep it compact: one file, no references folder unless a real second file earns its place. Any content edit changes the digest and revokes persisted host approvals, so edits batch into version bumps.\n- Fleet presentation standard inherited by every skill: verdict first, source line verbatim from the server result, freshness stamp shown, paid rungs named only at the point they unlock something.\n"}];
// Per-server privacy page (stamped by build.py from config "privacy").
const PRIVACY = "# Privacy \u2014 Restaurant Chain Inspection Risk MCP\n\nLast updated December 28, 2026.\n\nOperated by Class Action Hero. Contact: classactionherohq@proton.me\nMCP endpoint: https://restaurant-risk-mcp.jzeichner.workers.dev/mcp\nRegistry name: app.classactionhero/restaurant-risk\n\n## Cookies\n\n**This server sets no cookies.** Cloudflare, which hosts the\nserver, may set cookies under its own policy.\n\n## What the server receives when you call it\n\n- **Tool-call arguments**: chain names, restaurant names or name\n  fragments, zips, cities, dates for risk_alerts, and watchlist\n  fleet_refs. Names and fragments you send are forwarded to the\n  city's Socrata open-data endpoint as the query, because the\n  server queries the inspection datasets live and holds no local\n  copy.\n- **Tool-call metadata**: per-tool and per-day call counts in\n  aggregate (fleet ToolStats store, operator-only).\n- **API key identifier, if you use a key.** Anonymous callers are\n  limited to 25 tool calls per day per IP address. A free fleet API\n  key raises the limit to 1,000 per day; keyed callers are counted\n  by a SHA-256 hash prefix of the key. The raw key is never stored\n  or logged by this server. Keys are issued at\n  https://classactionhero.app/api/ .\n\n## What the server does not do\n\nNo sale of data. No advertising or third-party trackers. Inspection\nrecords are public records; native city grades are always shown\nverbatim beside this server's HIGH / MEDIUM / LOW verdict, so the\ncity's own words are never replaced by the server's summary.\n\n## Retention\n\nAggregate per-tool, per-day counts, and per-key-hash daily limit\ncounters. Queries are processed at call time against the live city\ndatasets. Deletion or correction requests:\nclassactionherohq@proton.me. Corrections to inspection records\nbelong to the publishing city.\n\n## What this server's tools access\n\nchain_report (every location of a chain, worst-first),\nlocation_history, inspection_search, risk_alerts (new failures,\nclosures, and high-risk results since a date), jurisdiction_coverage,\nand the WRF v1 watchlist tools add_to_roster and check_roster\n(sibling-server refs report FOREIGN_REF with the owner named).\n\n## Data sources\n\nCity health inspection open data via Socrata, queried live:\nNew York City (data.cityofnewyork.us 43nn-pn8j), Chicago\n(data.cityofchicago.org 4ijn-s7e5), Austin\n(data.austintexas.gov ecmv-9xxi), San Francisco\n(data.sfgov.org tvy3-wexg). 660,265 rows total at the 2026-12-28\nprobe.\n";
// Golden sample for the trust page (stamped by build.py from config
// "golden": {tool, args}; null = no sample configured).
const GOLDEN = {"tool": "jurisdiction_coverage", "args": {}};
// Audit receipts on/off for this server (config "receipts": true).
// Live only when the server also holds a RECEIPT_SIGNING_KEY secret.
const RECEIPTS_ENABLED = false;
// === END SERVER CONFIG ==============================================

const KEY_VERIFY_URL = "https://cah-api-tiers.jzeichner.workers.dev/v1/usage";
const KEY_PREFIX = "cah_live_";
const KEY_SIGNUP_URL = "https://classactionhero.app/api/";
const DATA_TTL_MS = 15 * 60 * 1000; // in-isolate cache

function todayPT() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
}

// === DATA LAYER (per-server: loadData + dataBlock) ===================
// loadData(env) returns the server's data handle (cached in-isolate).
// dataBlock(data) returns the runtime freshness block (counts + as-of)
// derived from the loaded data, never from baked constants.
// === END DATA LAYER ==================================================

// ---------------------------------------------------------------------------
// Result envelope: payload as text block + structuredContent, source
// line as a second text block (first block stays plain JSON so
// existing parsers are unaffected).
// ---------------------------------------------------------------------------

function envelope(payload, data) {
  return {
    ...payload,
    source: SOURCE,
    data: dataBlock(data),
    version: todayPT(),
    generated_at: new Date().toISOString(),
  };
}

function dataResult(payload, data) {
  const full = envelope(payload, data);
  return {
    content: [
      { type: "text", text: JSON.stringify(full) },
      { type: "text", text: SOURCE_LINE },
    ],
    structuredContent: full,
  };
}

// Error results intentionally have no structuredContent (see header).
function toolError(message) {
  return { content: [{ type: "text", text: message }], isError: true };
}

// ---------------------------------------------------------------------------
// Cross-server pointer engine (chassis v1.1.0, synergy spec
// cross-pointer-and-fleet-key.md). Hard rules, enforced here, not in
// per-server code:
// - AT MOST ONE pointer per result.
// - Fires only on an adjacency trigger whose declarative condition
//   checks out against the payload the server ALREADY produced (no
//   extra upstream call), or on a cap hit (capPointer below).
// - NEVER on a paid-tier result: pointers are a free/keyed-funnel
//   device. Anonymous and free-tier keyed results are eligible; any
//   other verified tier is paid and stays clean.
// - NEVER on error results.
// The line is appended AFTER the source line as its own text block.
// ---------------------------------------------------------------------------

function payloadOf(result) {
  if (result && result.structuredContent) return result.structuredContent;
  try {
    const t = result && result.content && result.content[0] &&
      result.content[0].text;
    return t ? JSON.parse(t) : null;
  } catch { return null; }
}

function fieldOf(payload, path) {
  let cur = payload;
  for (const part of String(path || "").split(".")) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = cur[part];
  }
  return cur;
}

function conditionMet(cond, payload) {
  if (!cond) return false; // no checkable condition, no pointer
  const v = fieldOf(payload, cond.field);
  if (v === undefined || v === null) return false;
  switch (cond.op) {
    case "gt": return typeof v === "number" && v > Number(cond.value);
    case "gte": return typeof v === "number" && v >= Number(cond.value);
    case "eq": return String(v) === String(cond.value);
    case "exists": return true;
    case "contains":
      return Array.isArray(v)
        ? v.map(String).includes(String(cond.value))
        : String(v).includes(String(cond.value));
    default: return false;
  }
}

function renderPointerLine(entry, payload) {
  const tpl = entry.line_template || "";
  const filled = tpl.replace(/\{([a-zA-Z0-9_.]+)\}/g, (m, f) => {
    if (f === "sibling") return entry.sibling_slug;
    const v = fieldOf(payload, f);
    return v === undefined || v === null ? m : String(v);
  });
  return filled.startsWith("Related:") ? filled : "Related: " + filled;
}

// Returns {entry, line} or null. Eligible callers: anonymous, or a
// verified FREE tier key. Paid tiers and everything else: null.
function adjacencyPointer(toolName, result, callCtx) {
  if (!Array.isArray(POINTERS) || !POINTERS.length) return null;
  if (!result || result.isError) return null;
  const tier = callCtx && callCtx.auth && callCtx.auth.tier;
  if (tier && tier !== "free") return null; // paid result stays clean
  const payload = payloadOf(result);
  if (!payload) return null;
  for (const entry of POINTERS) {
    if (!entry || !Array.isArray(entry.trigger_tools)) continue;
    if (!entry.trigger_tools.includes(toolName)) continue;
    if (Array.isArray(entry.triggers) && !entry.triggers.includes("adjacency")) continue;
    if (conditionMet(entry.condition, payload)) {
      return { entry, line: renderPointerLine(entry, payload) };
    }
  }
  return null;
}

// Cap-hit pointer (trigger T2): ONE sibling relevant to the capped
// tool, named inside the cap message. No payload exists on a cap hit,
// so no condition is evaluated; relevance is the trigger_tools match.
function capPointer(toolName) {
  if (!Array.isArray(POINTERS)) return null;
  for (const entry of POINTERS) {
    if (!entry || !Array.isArray(entry.trigger_tools)) continue;
    if (!entry.trigger_tools.includes(toolName)) continue;
    if (Array.isArray(entry.triggers) && !entry.triggers.includes("cap")) continue;
    const line = entry.cap_line || entry.line_template || "";
    if (!line) continue;
    return { entry, line: line.startsWith("Related:") ? line : "Related: " + line };
  }
  return null;
}

const FLEET_KEY_SENTENCE = "One free key, every Fleet server.";

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

function envelopeSchema(props, required) {
  return {
    type: "object",
    properties: { ...props, source: { type: "string" } },
    required: [...(required || []), "source"],
    additionalProperties: true,
  };
}

// === TOOLS MODULE PLACEHOLDER (injected by build.py from tools.js) ===
// TOOLS-BEGIN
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

// TOOLS-END
// === TOOLS (per-server) ==============================================
// Each tool: { example, title, description (say exactly when to call
// it and what it returns), inputSchema, outputSchema, annotations,
// async run(args, data, callCtx) }.
// === END TOOLS =======================================================

// Surface profile resolution (chassis v1.2.6). Returns "lite"
// only when this server stamps a lite set AND the request asks
// for it; anything else is the full surface (null).
function requestProfile(ctx) {
  if (!Array.isArray(LITE_TOOLS) || !LITE_TOOLS.length) return null;
  const req = ctx && ctx.request;
  if (!req) return null;
  try {
    if (new URL(req.url).searchParams.get("profile") === "lite") return "lite";
  } catch { /* fall through to the header check */ }
  const h = req.headers && req.headers.get("X-MCP-Profile");
  if (h && h.trim().toLowerCase() === "lite") return "lite";
  return null;
}

function liteAllows(ctx, name) {
  if (requestProfile(ctx) !== "lite") return true;
  return LITE_TOOLS.includes(name);
}

function toolList(profile) {
  return Object.entries(TOOLS)
    .filter(([name]) => profile !== "lite" || !Array.isArray(LITE_TOOLS) || LITE_TOOLS.includes(name))
    .map(([name, t]) => {
    const entry = {
      name,
      title: t.title || name,
      description: t.example ? `${t.description} Example: ${t.example}.` : t.description,
      inputSchema: t.inputSchema,
    };
    if (t.outputSchema) entry.outputSchema = t.outputSchema;
    if (t.annotations) entry.annotations = { ...t.annotations, title: t.title || name };
    return entry;
  });
}

// ---------------------------------------------------------------------------
// Funnel responses (chassis v1.2.5, CTR program W4; spec:
// mcp-fleet/agent-ctr-2026-12-30/FUNNEL.md). Everything in this
// section is inert unless the server's config stamps a FUNNEL
// block. The taste itself is per-server: the tools module may
// define funnelTaste(data, toolName) returning the bounded taste
// object (counts / verdict class / standing summary only, computed
// from the same live data the caller asked about). One taste per
// caller per day; tasteServed is per-isolate in-memory, like the
// cap buckets it rides beside.
// ---------------------------------------------------------------------------

const tasteServed = new Map();

function tasteAlreadyServed(bucketId) {
  const day = todayPT();
  const id = day + "|" + bucketId;
  if (tasteServed.has(id)) return true;
  if (tasteServed.size > 5000) {
    for (const k of tasteServed.keys()) {
      if (!k.startsWith(day + "|")) tasteServed.delete(k);
    }
  }
  tasteServed.set(id, true);
  return false;
}

function funnelNextStep() {
  return {
    action: "get_free_key",
    url: KEY_SIGNUP_URL,
    key_works_on: "all 13 fleet servers",
    keyed_cap_per_day: KEYED_DAILY_CAP,
    how: "Send the key as 'Authorization: Bearer <key>' on later calls.",
  };
}

function funnelPaidPath() {
  if (!FUNNEL || !FUNNEL.paid_path) return null;
  return {
    exists: true,
    summary: FUNNEL.paid_path.summary,
    url: FUNNEL.paid_path.url,
  };
}

// Shape 1: an anonymous cap hit as a normal tool result (a cap is
// a state, not a failure). Returns null when the data layer cannot
// load, so the dispatch falls back to the legacy cap message: the
// funnel must never turn a cap hit into an outage.
async function funnelCapResult(env, name, bucketId) {
  let data = null;
  try { data = await loadData(env); } catch { data = null; }
  if (!data) return null;
  const payload = {
    status: "cap_reached",
    server: REGISTRY_NAME,
    tool: name,
    limit: {
      scope: "anonymous", cap_per_day: ANON_DAILY_CAP,
      resets: "PT midnight",
    },
    next_step: funnelNextStep(),
  };
  const pp = funnelPaidPath();
  if (pp) payload.paid_path = pp;
  if (tasteAlreadyServed(bucketId)) {
    payload.taste_note =
      "The once-a-day taste was already served to this caller today.";
  } else {
    let taste = null, tasteErr = null;
    try {
      taste = (typeof funnelTaste === "function")
        ? await funnelTaste(data, name) : null;
    } catch (e) { tasteErr = e; }
    if (taste) {
      payload.taste = taste;
    } else {
      payload.taste_note = "No taste is available for this server" +
        (tasteErr
          ? `: ${String(tasteErr.message || tasteErr).slice(0, 80)}`
          : ".");
    }
  }
  const full = envelope(payload, data);
  const text =
    `Daily free limit reached on ${SERVER_INFO.name} ` +
    `(${ANON_DAILY_CAP} anonymous calls/day). A free fleet key ` +
    `raises this to ${KEYED_DAILY_CAP.toLocaleString("en-US")}/day: ` +
    `${KEY_SIGNUP_URL}.`;
  return {
    content: [
      { type: "text", text },
      { type: "text", text: SOURCE_LINE },
    ],
    structuredContent: full,
  };
}

// Shape 2: a keyRequired tool called without a key. Same envelope
// family as Shape 1; the tool states what it would have returned
// (keyRequiredNote, from its description's answer shape) — a batch
// tool cannot honestly taste without running, so no taste is
// computed here. A declared free sibling rides as try_instead.
function funnelKeyRequiredResult(name, tool, data) {
  const payload = {
    status: "key_required",
    server: REGISTRY_NAME,
    tool: name,
    next_step: funnelNextStep(),
  };
  if (tool.keyRequiredNote) payload.would_return = tool.keyRequiredNote;
  const pp = funnelPaidPath();
  if (pp) payload.paid_path = pp;
  if (tool.keyRequiredFreeSibling) {
    payload.try_instead = tool.keyRequiredFreeSibling;
  }
  const full = envelope(payload, data);
  const text =
    `${name} requires a free fleet key (no key was sent with this ` +
    `call). Get one at ${KEY_SIGNUP_URL} and resend with the key ` +
    `as an 'Authorization: Bearer <key>' header.`;
  return {
    content: [
      { type: "text", text },
      { type: "text", text: SOURCE_LINE },
    ],
    structuredContent: full,
  };
}

// Shape 3: attach a tool-declared routing answer to an error
// result. The first text block stays the existing error text
// verbatim; the routing object rides as a second text block (the
// {error, try_instead} shape) and in _meta.try_instead. Error
// results still carry no structuredContent (header rule).
function funnelTryInstead(result, tool, args) {
  if (!FUNNEL || !result || !result.isError) return;
  if (!tool || typeof tool.routeError !== "function") return;
  const first = (result.content && result.content[0] &&
    result.content[0].text) || "";
  let ti = null;
  try { ti = tool.routeError(args || {}, first); } catch { ti = null; }
  if (!ti || !ti.tool) return;
  const block = JSON.stringify({ error: first, try_instead: ti });
  result.content = [...(result.content || []),
    { type: "text", text: block }];
  result._meta = { ...(result._meta || {}), try_instead: ti };
}

// Shape 4: the success footer. The state an agent needs to plan
// its next call (keyed? how much room in this scope?), plus the
// adjacency pointer line as sibling_hint when the pointer engine
// already fired one for this result. Hero tools only (config
// "hero_tools"); never a fleet directory dump.
function funnelFooter(result, name, keyed, ptr) {
  if (!FUNNEL || !result || result.isError) return;
  if (!Array.isArray(FUNNEL.hero_tools) ||
      !FUNNEL.hero_tools.includes(name)) return;
  const fleet = {
    keyed: !!keyed,
    calls_today_scope: keyed
      ? `keyed ${KEYED_DAILY_CAP}/day`
      : `anonymous ${ANON_DAILY_CAP}/day`,
  };
  if (ptr && ptr.line) fleet.sibling_hint = ptr.line;
  result._meta = { ...(result._meta || {}), fleet };
}

// ---------------------------------------------------------------------------
// JSON-RPC handling
// ---------------------------------------------------------------------------

function rpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

// ---------------------------------------------------------------------------
// Key funnel (milk-program Lane 2 pattern)
// ---------------------------------------------------------------------------


// Fleet fetch: prefer a Cloudflare service binding (env.<NAME>, no
// public HTTP hop) and fall back to a plain fetch. A Worker fetching
// a *.workers.dev URL gets Cloudflare error 1042, which silently
// degraded the key funnel to anonymous and broke sibling joins
// until 2026-12-28; service bindings are the fix (see
// ~/workspace/mcp-fleet/chassis-1042-fix-2026-12-28/FIX.md).
async function fleetFetch(env, bindingName, url, init) {
  const svc = env && env[bindingName];
  if (svc && typeof svc.fetch === "function") return svc.fetch(url, init);
  return fetch(url, init);
}

async function resolveKey(request, ctx) {
  if (!request) return null;
  const authz = request.headers.get("Authorization") || "";
  const m = authz.match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  const key = m[1].trim();
  if (!key.startsWith(KEY_PREFIX)) return "invalid";
  if (ctx && ctx.authCache && ctx.authCache.has(key)) return ctx.authCache.get(key);
  let out = null;
  try {
    const res = await fleetFetch(ctx && ctx.env, "API_TIERS", KEY_VERIFY_URL, {
      headers: {
        Authorization: `Bearer ${key}`,
        "User-Agent": `${SERVER_INFO.name}-mcp/1.0 (${MCP_ENDPOINT})`,
      },
      signal: AbortSignal.timeout(5000),
    });
    if (res.status === 200) {
      const body = await res.json().catch(() => null);
      if (body && typeof body.tier === "string") out = { tier: body.tier };
    } else if (res.status === 401 || res.status === 403) {
      out = "invalid";
    } else {
      out = "unreachable";
    }
  } catch {
    out = "unreachable"; // store unreachable: anonymous depth, never an outage
  }
  if (ctx && ctx.authCache) ctx.authCache.set(key, out);
  return out;
}

const ANON_DAILY_CAP = 25;
const KEYED_DAILY_CAP = 1000;
const capBuckets = new Map();

function capExceeded(bucketId, limit) {
  const day = todayPT();
  const id = day + "|" + bucketId;
  let b = capBuckets.get(id);
  if (!b) {
    if (capBuckets.size > 5000) {
      for (const k of capBuckets.keys()) {
        if (!k.startsWith(day + "|")) capBuckets.delete(k);
      }
    }
    b = { count: 0 };
    capBuckets.set(id, b);
  }
  b.count += 1;
  return b.count > limit;
}

function extractBearerKey(request) {
  if (!request) return null;
  const authz = request.headers.get("Authorization") || "";
  const m = authz.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

async function hashKey(key) {
  const buf = await crypto.subtle.digest(
    "SHA-256", new TextEncoder().encode(key));
  return [...new Uint8Array(buf)]
    .map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

const ANON_CAP_MESSAGE =
  `Daily limit reached for anonymous MCP calls (${ANON_DAILY_CAP} per day). ` +
  "A free API key raises the limit to 1,000 calls per day and works across " +
  `the whole fleet: sign up with your email at ${KEY_SIGNUP_URL} and send ` +
  "the key as an Authorization: Bearer header with your MCP requests. " +
  SOURCE_LINE;

const KEYED_CAP_MESSAGE =
  `Daily limit reached for keyed MCP calls (${KEYED_DAILY_CAP} per day). ` +
  "Your API key has used its 1,000 MCP calls for today. " + SOURCE_LINE;

// Best-effort ToolStats fire-and-forget; a counting failure never
// affects the call.
function statsFire(env, ctx, path) {
  if (!env || !env.TOOL_STATS) return;
  try {
    const stub = env.TOOL_STATS.get(env.TOOL_STATS.idFromName("global"));
    const p = stub.fetch("https://tool-stats" + path).catch(() => {});
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(p);
  } catch { /* counting is best-effort */ }
}

const METHOD_BUCKETS = [
  "initialize", "tools/list", "tools/call", "ping",
  "resources/list", "resources/read", "prompts/list", "prompts/get",
  "notifications/initialized", "skills/list", "skills/get", "other",
];

// ---------------------------------------------------------------------------
// Agent measurement (chassis v1.2.3, CTR program W1; spec in
// mcp-fleet/agent-ctr-2026-12-30/MEASUREMENT.md). Three event types
// are recorded in the ToolStats DO: initialize (with a fingerprint),
// tools/list, tools/call (with outcome). The fingerprint is a
// SHA-256 over clientInfo name + version + protocolVersion +
// (verified key id | caller IP /24): it identifies an agent
// software setup, never a person, and no raw IP is ever stored (the
// /24 enters only as hash input). Sessions join on the
// Mcp-Session-Id header when the client sends one, else on a hash
// of IP /24 + presented-key hash + user-agent; the join is an
// approximation for stateless clients and the stats read says so
// via field naming, not fine print. Recording is awaited (so a
// session's events land in order) but fail-silent: a measurement
// failure never changes a response.
// ---------------------------------------------------------------------------

const AGENT_CRAWLER_PATTERNS = [
  "fleet-health", "ctr-program-probe", "glama", "registry", "validator",
];

function agentIsCrawler(clientName, ua) {
  const n = String(clientName || "").toLowerCase();
  const u = String(ua || "").toLowerCase();
  return AGENT_CRAWLER_PATTERNS.some((p) => n.includes(p) || u.includes(p));
}

function ipPrefix(ip) {
  const s = String(ip || "");
  if (/^\d+\.\d+\.\d+\.\d+$/.test(s)) {
    return s.split(".").slice(0, 3).join(".") + ".0/24";
  }
  if (s.includes(":")) return s.split(":").slice(0, 3).join(":") + "::/48";
  return "unknown";
}

// Hash of the fleet key as presented (no store verification): used
// only to keep a session's join key stable across its requests.
async function presentedKeyHash(request) {
  const raw = extractBearerKey(request);
  if (!raw || !raw.startsWith(KEY_PREFIX)) return null;
  return hashKey(raw);
}

async function agentJoinKey(request, keyHash) {
  if (!request) return "f:unknown";
  const sid = request.headers.get("Mcp-Session-Id");
  if (sid) return "s:" + (await fleetSha256Hex(sid)).slice(0, 32);
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const ua = request.headers.get("User-Agent") || "";
  const input = ipPrefix(ip) + "|" + (keyHash || "anon") + "|" + ua.slice(0, 120);
  return "f:" + (await fleetSha256Hex(input)).slice(0, 32);
}

async function agentEvent(env, payload) {
  if (!env || !env.TOOL_STATS) return;
  try {
    const stub = env.TOOL_STATS.get(env.TOOL_STATS.idFromName("global"));
    await stub.fetch("https://tool-stats/agent-event", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch { /* measurement is best-effort; never affects the call */ }
}

async function agentObserveInitialize(env, ctx, params) {
  try {
    const request = ctx && ctx.request;
    if (!request) return;
    const ci = (params && params.clientInfo) || {};
    const name = typeof ci.name === "string" ? ci.name.slice(0, 80) : "";
    const version = typeof ci.version === "string" ? ci.version.slice(0, 40) : "";
    const proto = params && typeof params.protocolVersion === "string"
      ? params.protocolVersion : "";
    const auth = await resolveKey(request, ctx);
    const keyed = !!(auth && typeof auth === "object");
    const pkh = await presentedKeyHash(request);
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const identity = keyed && pkh ? "key:" + pkh : "ip:" + ipPrefix(ip);
    const fp = (await fleetSha256Hex(
      [name, version, proto, identity].join("\n"))).slice(0, 32);
    await agentEvent(env, {
      type: "init", fp, family: name || "unknown", keyed,
      crawler: agentIsCrawler(name, request.headers.get("User-Agent")),
      join: await agentJoinKey(request, pkh),
    });
  } catch { /* best-effort */ }
}

async function agentObserveList(env, ctx) {
  try {
    const request = ctx && ctx.request;
    if (!request) return;
    await agentEvent(env, {
      type: "list",
      join: await agentJoinKey(request, await presentedKeyHash(request)),
    });
  } catch { /* best-effort */ }
}

async function agentObserveCall(env, ctx, ok) {
  try {
    const request = ctx && ctx.request;
    if (!request) return;
    await agentEvent(env, {
      type: "call", ok: !!ok,
      join: await agentJoinKey(request, await presentedKeyHash(request)),
    });
  } catch { /* best-effort */ }
}


// ---------------------------------------------------------------------------
// Skills manifest helper. Through chassis v1.2.1 this backed the
// SEP-2640 skills/list + skills/get MCP methods and the skill://
// resources; v1.2.2 removed those MCP methods (method-not-found now)
// after the Claude Connectors Directory rejection, so skillManifest
// is retained only for a possible future re-advertisement (see the
// v1.2.2 note at CHASSIS_VERSION for the two fixes that must land
// first). The live skills surface is the HTTP well-known index
// below (skillsWellKnownIndex), which is unchanged.
// ---------------------------------------------------------------------------

async function fleetSha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function skillManifest() {
  const out = [];
  for (const sk of SKILLS) {
    out.push({
      name: sk.name,
      description: sk.description,
      files: [{
        path: "SKILL.md",
        digest: await fleetSha256Hex(sk.content),
        size: new TextEncoder().encode(sk.content).length,
      }],
    });
  }
  return out;
}

// Agent Skills discovery index (agentskills.io discovery v0.2.0, the
// document skills.sh and the npx skills installer crawl). Entries are
// generated from the same SKILLS stamped into this server, so
// the index can never drift from the served skills; the digest is the
// SHA-256 of the exact SKILL.md bytes served at the entry's url.
async function skillsWellKnownIndex(origin) {
  const out = [];
  for (const sk of SKILLS) {
    out.push({
      name: sk.name,
      description: sk.description,
      type: "skill-md",
      url: `${origin}/.well-known/skills/${sk.name}/SKILL.md`,
      digest: "sha256:" + (await fleetSha256Hex(sk.content)),
    });
  }
  return {
    $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json",
    skills: out,
  };
}

export async function handleRpc(msg, env, ctx) {
  const { id, method, params } = msg || {};
  const isNotification = id === undefined || id === null;

  if (method !== "tools/call") {
    const bucket = METHOD_BUCKETS.includes(method) ? method : "other";
    let path = "/count-method?method=" + encodeURIComponent(bucket);
    if (method === "initialize" && params && params.clientInfo &&
        typeof params.clientInfo.name === "string" && params.clientInfo.name) {
      path += "&client=" + encodeURIComponent(params.clientInfo.name.slice(0, 80));
    }
    statsFire(env, ctx, path);
  }

  switch (method) {
    case "initialize": {
      await agentObserveInitialize(env, ctx, params);
      // Honest versioning: negotiate to the client's version when
      // supported, else our latest supported. Never echo a version
      // this server does not implement.
      const requested = params && params.protocolVersion;
      const negotiated = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
        ? requested
        : PROTOCOL_VERSION;
      return rpcResult(id, {
        protocolVersion: negotiated,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
        data: await dataBlockSafe(env),
      });
    }
    case "ping":
      return isNotification ? null : rpcResult(id, {});
    case "tools/list":
      await agentObserveList(env, ctx);
      return rpcResult(id, { tools: toolList(requestProfile(ctx)) });
    // v1.2.2: skills/list, skills/get, resources/list,
    // resources/templates/list, resources/read and prompts/* are
    // intentionally NOT handled here. They fall through to the
    // default method-not-found (-32601), the proven-approved shape
    // (see the v1.2.2 note at CHASSIS_VERSION). Skills remain
    // available over HTTP at /.well-known/skills/ only.
    case "tools/call": {
      const name = params && params.name;
      const tool = TOOLS[name];
      if (!tool) {
        statsFire(env, ctx, "/count-method?method=" + encodeURIComponent("tools/call"));
        await agentObserveCall(env, ctx, false);
        return rpcError(id, -32602, `unknown tool: ${name}`);
      }
      if (!liteAllows(ctx, name)) {
        statsFire(env, ctx, "/count-method?method=" + encodeURIComponent("tools/call"));
        await agentObserveCall(env, ctx, false);
        return rpcError(id, -32602, `tool ${name} is not served on the lite profile of this server; connect to the same endpoint without ?profile=lite for the full tool surface`);
      }
      // Funnel: resolve the caller's key (memoized per request). A
      // verified key of ANY tier makes the caller keyed. Invalid or
      // unreachable store = anonymous (fail soft, never an outage).
      const request = ctx && ctx.request;
      const auth = await resolveKey(request, ctx);
      const keyed = !!(auth && typeof auth === "object");
      const rawKey = keyed ? extractBearerKey(request) : null;
      statsFire(env, ctx, "/count?tool=" + encodeURIComponent(name));
      statsFire(env, ctx, "/count-method?method=" + encodeURIComponent("tools/call"));
      statsFire(env, ctx, "/count-auth?kind=" + (keyed ? "keyed" : "anonymous"));
      const ip = (request && request.headers.get("CF-Connecting-IP")) || "unknown";
      const keyHash = keyed && rawKey ? await hashKey(rawKey) : null;
      let capped = false;
      if (keyed && keyHash) {
        capped = capExceeded("key:" + keyHash, KEYED_DAILY_CAP);
      } else {
        capped = capExceeded("ip:" + ip, ANON_DAILY_CAP);
      }
      if (capped) {
        statsFire(env, ctx, "/count-cap");
        // Funnel Shape 1 (v1.2.5, config-gated, anonymous only):
        // the structured cap envelope replaces the plain error
        // text. Any failure inside the funnel falls back to the
        // legacy message below, byte for byte.
        let cappedResult = null;
        if (FUNNEL && !keyed) {
          try {
            cappedResult = await funnelCapResult(env, name, "ip:" + ip);
          } catch { cappedResult = null; }
        }
        if (!cappedResult) {
          let msg = (keyed ? KEYED_CAP_MESSAGE : ANON_CAP_MESSAGE) +
            " " + FLEET_KEY_SENTENCE;
          const cp = capPointer(name);
          if (cp) {
            msg += " " + cp.line;
            statsFire(env, ctx, "/count-pointer?tool=" +
              encodeURIComponent(name) + "&sibling=" +
              encodeURIComponent(cp.entry.sibling_slug));
          }
          cappedResult = toolError(msg);
        }
        await maybeReceipt(env, {
          name, args: params.arguments || {}, result: cappedResult,
          state: "denied", policy: "cap_hit", keyed, auth, keyHash,
        });
        await agentObserveCall(env, ctx, false);
        return rpcResult(id, cappedResult);
      }
      if (keyHash) {
        statsFire(env, ctx, "/count-key?hash=" + encodeURIComponent(keyHash));
      }
      const callCtx = {
        env: env || {},
        auth: keyed ? auth : null,
        authStatus: keyed ? "keyed:" + auth.tier
          : auth === "invalid" ? "invalid_key_ignored"
          : auth === "unreachable" ? "key_store_unreachable_anonymous"
          : "anonymous",
      };
      try {
        const data = await loadData(env);
        // Funnel Shape 2 (v1.2.5, config-gated): a keyRequired tool
        // called without a key gets the key_required envelope
        // instead of running. The tool does not run, so nothing it
        // would have charged for is computed or leaked.
        if (FUNNEL && tool.keyRequired && !keyed) {
          const krResult = funnelKeyRequiredResult(name, tool, data);
          await maybeReceipt(env, {
            name, args: params.arguments || {}, result: krResult,
            state: "denied", policy: "key_required", keyed, auth, keyHash,
          });
          await agentObserveCall(env, ctx, false);
          return rpcResult(id, krResult);
        }
        const result = await tool.run(params.arguments || {}, data, callCtx);
        // Funnel Shape 3: routing answer on error results.
        funnelTryInstead(result, tool, params.arguments || {});
        const ptr = adjacencyPointer(name, result, callCtx);
        if (ptr && Array.isArray(result.content)) {
          result.content = [...result.content,
            { type: "text", text: ptr.line }];
          statsFire(env, ctx, "/count-pointer?tool=" +
            encodeURIComponent(name) + "&sibling=" +
            encodeURIComponent(ptr.entry.sibling_slug));
        }
        // Funnel Shape 4: the _meta.fleet state footer on
        // successful hero-tool results.
        funnelFooter(result, name, keyed, ptr);
        await maybeReceipt(env, {
          name, args: params.arguments || {}, result,
          state: result.isError ? "error" : "ok", policy: "allowed",
          keyed, auth, keyHash,
        });
        await agentObserveCall(env, ctx, !result.isError);
        return rpcResult(id, result);
      } catch (e) {
        const errResult = toolError(`tool failed: ${e.message}`);
        funnelTryInstead(errResult, tool, params.arguments || {});
        await maybeReceipt(env, {
          name, args: params.arguments || {}, result: errResult,
          state: "error", policy: "allowed", keyed, auth, keyHash,
        });
        await agentObserveCall(env, ctx, false);
        return rpcResult(id, errResult);
      }
    }
    default:
      if (isNotification) return null;
      return rpcError(id, -32601, `method not found: ${method}`);
  }
}

// ---------------------------------------------------------------------------
// Best-effort free-tier rate limit: per-IP fixed window, per isolate.
// ---------------------------------------------------------------------------

const RATE_LIMIT = 600; // requests per window per IP
const RATE_WINDOW_MS = 60 * 60 * 1000;
const rateBuckets = new Map();

function rateLimited(ip) {
  const now = Date.now();
  const b = rateBuckets.get(ip);
  if (!b || now - b.start > RATE_WINDOW_MS) {
    rateBuckets.set(ip, { start: now, count: 1 });
    return false;
  }
  b.count += 1;
  return b.count > RATE_LIMIT;
}

// ---------------------------------------------------------------------------
// ToolStats Durable Object: per-tool counts plus per-day maps for
// methods, initialize clientInfo names, the keyed/anonymous split and
// cap hits (35-day rolling window). Plain class (no cloudflare:workers
// import) so this file stays dependency-free and node-importable.
// Read surface: GET /admin/tool-stats (X-Admin-Secret).
// ---------------------------------------------------------------------------

function dayDiff(a, b) {
  // Whole days between two YYYY-MM-DD dates (PT day strings).
  const ms = Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z");
  return Math.round(ms / 86400000);
}

function pruneDays(map) {
  const keys = Object.keys(map).sort();
  while (keys.length > 35) delete map[keys.shift()];
  return map;
}

// Agent-measurement day record (v1.2.3). fpSet holds the day's
// distinct agent fingerprints (capped at 500; beyond the cap the
// day reports fingerprint_cap: true and unique counts stop growing
// while event counts keep counting). families[fam] tracks
// initialize events, unique fingerprints, tools/list events and
// tools/call events attributed through the session join.
function emptyAgentDay() {
  return {
    init: 0, list: 0, firstCall: 0, repeatCall: 0, payoff: 0,
    keyedSessions: 0, crawlerInit: 0, fpSet: [], fpOverflow: false,
    families: {},
  };
}

function agentDayView(d, authBucket) {
  const fams = {};
  for (const [fam, fe] of Object.entries(d.families || {})) {
    fams[fam] = {
      initialize_events: fe.init || 0,
      unique_fingerprints: fe.uniq || 0,
      tools_list_events: fe.list || 0,
      tools_call_events: fe.calls || 0,
    };
  }
  const keyed = (authBucket && authBucket.tools_call_keyed) || 0;
  const anon = (authBucket && authBucket.tools_call_anonymous) || 0;
  return {
    initialize_events: d.init || 0,
    unique_fingerprints: (d.fpSet || []).length,
    fingerprint_cap: d.fpOverflow ? "500+" : null,
    tools_list_events: d.list || 0,
    first_call_sessions: d.firstCall || 0,
    repeat_call_sessions: d.repeatCall || 0,
    payoff_sessions: d.payoff || 0,
    keyed_sessions: d.keyedSessions || 0,
    keyed_share_calls: keyed + anon > 0
      ? Math.round((keyed / (keyed + anon)) * 1000) / 1000 : null,
    crawler_initialize_events: d.crawlerInit || 0,
    by_client_family: fams,
  };
}

export class ToolStats {
  constructor(state, env) {
    this.storage = state.storage;
  }

  async bumpDayMap(key, field) {
    const map = (await this.storage.get(key)) || {};
    const day = todayPT();
    const bucket = map[day] || {};
    bucket[field] = (bucket[field] || 0) + 1;
    map[day] = bucket;
    pruneDays(map);
    await this.storage.put(key, map);
    return bucket[field];
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/count") {
      const tool = String(url.searchParams.get("tool") || "unknown").slice(0, 80);
      const counts = (await this.storage.get("counts")) || {};
      counts[tool] = (counts[tool] || 0) + 1;
      const days = (await this.storage.get("days")) || {};
      const day = todayPT();
      const bucket = days[day] || {};
      bucket[tool] = (bucket[tool] || 0) + 1;
      days[day] = bucket;
      pruneDays(days);
      await this.storage.put("counts", counts);
      await this.storage.put("days", days);
      return Response.json({ ok: true, tool, total: counts[tool] });
    }
    if (url.pathname === "/count-method") {
      const raw = String(url.searchParams.get("method") || "other");
      const method = METHOD_BUCKETS.includes(raw) ? raw : "other";
      const total = await this.bumpDayMap("methodDays", method);
      const client = String(url.searchParams.get("client") || "").slice(0, 80);
      if (client) await this.bumpDayMap("clientDays", client);
      return Response.json({ ok: true, method, total });
    }
    if (url.pathname === "/count-auth") {
      const kind = url.searchParams.get("kind") === "keyed"
        ? "tools_call_keyed" : "tools_call_anonymous";
      const total = await this.bumpDayMap("authDays", kind);
      return Response.json({ ok: true, kind, total });
    }
    if (url.pathname === "/count-cap") {
      const total = await this.bumpDayMap("authDays", "cap_hits");
      return Response.json({ ok: true, kind: "cap_hits", total });
    }
    if (url.pathname === "/count-pointer") {
      // Pointer measurement (v1.1.0): one counter per tool>sibling
      // pair per day. The fleet rollup joins this with first-seen
      // key data on the sibling to compute pointer-to-first-call
      // rates; a pair under 0.5% after 60 days loses its map row.
      const tool = String(url.searchParams.get("tool") || "unknown").slice(0, 80);
      const sibling = String(url.searchParams.get("sibling") || "unknown").slice(0, 80);
      const total = await this.bumpDayMap("pointerDays", tool + ">" + sibling);
      return Response.json({ ok: true, kind: "pointer", total });
    }
    if (url.pathname === "/count-key") {
      // Per-key-hash usage (v1.1.0) for the cross-server key rollup:
      // hash prefix only (32 hex chars of SHA-256, as in the cap
      // buckets), never a raw key. Records first/last day + calls
      // on THIS server; the rollup joins across servers by hash.
      const hash = String(url.searchParams.get("hash") || "").slice(0, 32);
      if (!/^[0-9a-f]{16,32}$/.test(hash)) {
        return Response.json({ ok: false, kind: "key_use" }, { status: 400 });
      }
      const keyUse = (await this.storage.get("keyUse")) || {};
      const day = todayPT();
      const rec = keyUse[hash] || { first: day, last: day, calls: 0 };
      rec.last = day;
      rec.calls += 1;
      keyUse[hash] = rec;
      // Bound storage: drop keys idle over 35 days, then oldest-seen
      // beyond 5,000 keys.
      for (const h of Object.keys(keyUse)) {
        if (dayDiff(keyUse[h].last, day) > 35) delete keyUse[h];
      }
      const hashes = Object.keys(keyUse);
      if (hashes.length > 5000) {
        hashes.sort((a, b) => (keyUse[a].last < keyUse[b].last ? -1 : 1));
        for (const h of hashes.slice(0, hashes.length - 5000)) delete keyUse[h];
      }
      await this.storage.put("keyUse", keyUse);
      return Response.json({ ok: true, kind: "key_use", calls: rec.calls });
    }
    if (url.pathname === "/receipt-reserve") {
      // Assigns prev_hash from the chain head, computes receipt_hash
      // over the canonical body (all fields except receipt_hash and
      // sig), stores the receipt unsigned; the worker signs and
      // attaches via /receipt-attach. Serialized here so concurrent
      // isolates cannot fork the chain.
      let f;
      try { f = await request.json(); } catch { return Response.json({ ok: false }, { status: 400 }); }
      if (!f || !f.receipt_id) return Response.json({ ok: false }, { status: 400 });
      const genesis = await receiptGenesis();
      const head = (await this.storage.get("receiptHead")) || genesis;
      const withPrev = { ...f, prev_hash: head };
      const hashBody = { ...withPrev };
      delete hashBody.receipt_hash;
      delete hashBody.sig;
      const hash = await fleetSha256Hex(canonicalJson(hashBody));
      const stored = { ...withPrev, receipt_hash: hash, sig: null };
      const order = (await this.storage.get("receiptOrder")) || [];
      await this.storage.put("receipt:" + f.receipt_id, stored);
      await this.storage.put("receiptByHash:" + hash, f.receipt_id);
      order.push(f.receipt_id);
      while (order.length > 1000) {
        const old = order.shift();
        const oldRec = await this.storage.get("receipt:" + old);
        if (oldRec) await this.storage.delete("receiptByHash:" + oldRec.receipt_hash);
        await this.storage.delete("receipt:" + old);
      }
      await this.storage.put("receiptOrder", order);
      await this.storage.put("receiptHead", hash);
      return Response.json({ ok: true, prev_hash: head, receipt_hash: hash });
    }
    if (url.pathname === "/receipt-attach") {
      let f;
      try { f = await request.json(); } catch { return Response.json({ ok: false }, { status: 400 }); }
      if (!f || !f.receipt_id) return Response.json({ ok: false }, { status: 400 });
      const rec = await this.storage.get("receipt:" + f.receipt_id);
      if (!rec) return Response.json({ ok: false }, { status: 404 });
      rec.sig = String(f.sig || "");
      await this.storage.put("receipt:" + f.receipt_id, rec);
      return Response.json({ ok: true });
    }
    if (url.pathname === "/receipt-get") {
      let rec = null;
      const id = url.searchParams.get("id");
      const hash = url.searchParams.get("hash");
      if (id) rec = (await this.storage.get("receipt:" + id)) || null;
      if (!rec && hash) {
        const rid = await this.storage.get("receiptByHash:" + hash);
        if (rid) rec = (await this.storage.get("receipt:" + rid)) || null;
      }
      if (!rec) return Response.json({ ok: false }, { status: 404 });
      return Response.json({ ok: true, receipt: rec });
    }
    if (url.pathname === "/receipt-head") {
      const genesis = await receiptGenesis();
      const head = (await this.storage.get("receiptHead")) || genesis;
      const order = (await this.storage.get("receiptOrder")) || [];
      return Response.json({ ok: true, head, genesis, count: order.length });
    }
    if (url.pathname === "/agent-event") {
      // Agent measurement (v1.2.3): initialize / tools/list /
      // tools/call session funnel. Sessions live for 2 hours in
      // `agentSessions` (the join window is 30 minutes; the extra
      // slack absorbs clock skew and slow clients) and are pruned
      // on every event. Crawler sessions are tracked so their
      // list/call events can be excluded, but they bump only
      // crawlerInit. A session record created by a list/call event
      // with no prior initialize is a stub (the client connected
      // before this chassis shipped, or never initialized); stubs
      // still count toward first/repeat/payoff when they qualify.
      let f;
      try { f = await request.json(); } catch { return Response.json({ ok: false }, { status: 400 }); }
      if (!f || !["init", "list", "call"].includes(f.type)) {
        return Response.json({ ok: false }, { status: 400 });
      }
      const day = todayPT();
      const now = Date.now();
      const agentDays = (await this.storage.get("agentDays")) || {};
      const d = agentDays[day] || emptyAgentDay();
      if (!Array.isArray(d.fpSet)) d.fpSet = [];
      if (!d.families || typeof d.families !== "object") d.families = {};
      const sessions = (await this.storage.get("agentSessions")) || {};
      for (const k of Object.keys(sessions)) {
        if (now - (sessions[k].t || 0) > 2 * 3600 * 1000) delete sessions[k];
      }
      const join = String(f.join || "").slice(0, 80);
      const getSess = () => {
        if (!join) return null;
        if (!sessions[join]) {
          sessions[join] = {
            t: now, listed: false, calls: 0, fc: false, rc: false,
            payoff: false, crawler: false, fam: null, stub: true,
          };
        }
        return sessions[join];
      };
      if (f.type === "init") {
        const s = getSess();
        if (s) {
          s.t = now; s.stub = false; s.crawler = !!f.crawler;
          s.fam = String(f.family || "unknown").slice(0, 80) || "unknown";
        }
        if (f.crawler) {
          d.crawlerInit += 1;
        } else {
          d.init += 1;
          const fam = String(f.family || "unknown").slice(0, 80) || "unknown";
          const fe = d.families[fam] ||
            (d.families[fam] = { init: 0, uniq: 0, list: 0, calls: 0 });
          fe.init += 1;
          const fp = String(f.fp || "");
          if (fp && !d.fpSet.includes(fp)) {
            if (d.fpSet.length < 500) { d.fpSet.push(fp); fe.uniq += 1; }
            else d.fpOverflow = true;
          }
          if (f.keyed) d.keyedSessions += 1;
        }
      } else if (f.type === "list") {
        const s = getSess();
        if (s) {
          s.t = now; s.listed = true;
          if (!s.crawler) {
            d.list += 1;
            if (s.fam) {
              const fe = d.families[s.fam] ||
                (d.families[s.fam] = { init: 0, uniq: 0, list: 0, calls: 0 });
              fe.list += 1;
            }
          }
        }
      } else if (f.type === "call") {
        const s = getSess();
        if (s) {
          s.t = now;
          if (!s.crawler) {
            if (s.fam) {
              const fe = d.families[s.fam] ||
                (d.families[s.fam] = { init: 0, uniq: 0, list: 0, calls: 0 });
              fe.calls += 1;
            }
            if (s.calls === 0) {
              if (s.listed && !s.fc) { d.firstCall += 1; s.fc = true; }
              if (f.ok && !s.payoff) { d.payoff += 1; s.payoff = true; }
            } else if (s.calls === 1) {
              if (!s.rc) { d.repeatCall += 1; s.rc = true; }
              if (!s.payoff) { d.payoff += 1; s.payoff = true; }
            }
            s.calls += 1;
          }
        }
      }
      agentDays[day] = d;
      pruneDays(agentDays);
      await this.storage.put("agentDays", agentDays);
      await this.storage.put("agentSessions", sessions);
      return Response.json({ ok: true, type: f.type });
    }
    if (url.pathname === "/read") {
      const counts = (await this.storage.get("counts")) || {};
      const days = (await this.storage.get("days")) || {};
      const methodDays = (await this.storage.get("methodDays")) || {};
      const clientDays = (await this.storage.get("clientDays")) || {};
      const authDays = (await this.storage.get("authDays")) || {};
      const pointerDays = (await this.storage.get("pointerDays")) || {};
      const keyUse = (await this.storage.get("keyUse")) || {};
      const agentDaysRaw = (await this.storage.get("agentDays")) || {};
      const today = todayPT();
      const agents = agentDayView(agentDaysRaw[today] || emptyAgentDay(),
        authDays[today] || {});
      const agentsDays = {};
      for (const [day, rec] of Object.entries(agentDaysRaw)) {
        agentsDays[day] = agentDayView(rec, authDays[day] || {});
      }
      const total = Object.values(counts).reduce((a, b) => a + b, 0);
      return Response.json({ total, counts, days, methodDays, clientDays, authDays, pointerDays, keyUse, agents, agentsDays, chassis: CHASSIS_VERSION });
    }
    return new Response("not found", { status: 404 });
  }
}

// ---------------------------------------------------------------------------
// Discovery documents (SEP-2127 server card + AI Catalog + llms.txt)
// ---------------------------------------------------------------------------

function serverCard() {
  // SEP-2127 (Final): cards describe remote connectivity only and
  // deliberately exclude primitives — no tools/resources/prompts
  // lists (that was the superseded SEP-1649 draft shape, removed
  // 2026-12-30). Description is the <=100-char registry text.
  return {
    $schema: "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
    name: REGISTRY_NAME,
    version: SERVER_INFO.version,
    title: SERVER_INFO.title,
    description: CARD_SHORT_DESCRIPTION || CARD_DESCRIPTION,
    websiteUrl: SERVER_INFO.websiteUrl,
    remotes: [
      {
        type: "streamable-http",
        url: MCP_ENDPOINT,
        supportedProtocolVersions: SUPPORTED_PROTOCOL_VERSIONS,
      },
    ],
  };
}

function aiCatalog() {
  return {
    specVersion: "1.0",
    entries: [
      {
        identifier: `urn:air:restaurant-risk-mcp.jzeichner.workers.dev:mcp:${SERVER_INFO.name}`,
        displayName: SERVER_INFO.title,
        type: "application/mcp-server-card+json",
        url: `https://${"restaurant-risk-mcp.jzeichner.workers.dev"}/server-card`,
      },
    ],
  };
}

function glamaJson() {
  return {
    $schema: "https://glama.ai/mcp/schemas/server.json",
    maintainers: ["ultimatejordan"],
  };
}

function llmsTxt() {
  const lines = [
    `# ${SERVER_INFO.title}`,
    "",
    CARD_DESCRIPTION,
    "",
    `MCP endpoint (Streamable HTTP, JSON-RPC 2.0): ${MCP_ENDPOINT}`,
    `Human page: ${HUMAN_URL}`,
    `Trust page: https://restaurant-risk-mcp.jzeichner.workers.dev/trust`,
    "",
    "## Tools",
    "",
  ];
  for (const [name, t] of Object.entries(TOOLS)) {
    lines.push(`- ${name}: ${t.title || name}. ${t.description}`);
  }
  lines.push(
    "",
    "## Access",
    "",
    `Anonymous callers get ${ANON_DAILY_CAP} tool calls per day. A free API ` +
    `key raises the limit to ${KEYED_DAILY_CAP} per day. ${FLEET_KEY_SENTENCE} ` +
    `Sign up at ${KEY_SIGNUP_URL} and send the key as an ` +
    "Authorization: Bearer header.",
    "",
    `Fleet chassis: v${CHASSIS_VERSION}`,
    "",
    SOURCE_LINE,
    "",
  );
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Trust page + audit receipts (chassis v1.2.0). The trust page is
// generated at request time from data the server already holds: its
// config, its live data block, and one live golden-query run shown
// with its source line. No figure on the page is baked.
//
// Receipts implement AUDIT-RECEIPTS-SPEC.md for servers whose config
// sets "receipts": true AND that hold a RECEIPT_SIGNING_KEY secret
// (per-server Ed25519 JWK). One receipt per tools/call outcome
// (ok / error / denied alike), hash-chained through the ToolStats
// Durable Object (the DO assigns prev_hash and receipt_hash, the
// worker signs, the DO stores the signature). A receipting failure
// degrades /health (receipts: "degraded"); it never changes the
// caller's answer. Argument and result CONTENT is never stored:
// hashes only.
// ---------------------------------------------------------------------------

let receiptsDegraded = false;
let receiptKmCache = null;

function escHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function canonicalJson(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(canonicalJson).join(",") + "]";
  const keys = Object.keys(v).sort();
  return "{" + keys.map((k) =>
    JSON.stringify(k) + ":" + canonicalJson(v[k])).join(",") + "}";
}

function uuidv7() {
  const now = Date.now();
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[0] = Math.floor(now / 2 ** 40) & 0xff;
  b[1] = Math.floor(now / 2 ** 32) & 0xff;
  b[2] = Math.floor(now / 2 ** 24) & 0xff;
  b[3] = Math.floor(now / 2 ** 16) & 0xff;
  b[4] = Math.floor(now / 2 ** 8) & 0xff;
  b[5] = now & 0xff;
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function b64urlEncode(buf) {
  let s = "";
  for (const x of new Uint8Array(buf)) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(s) {
  const t = String(s).replace(/-/g, "+").replace(/_/g, "/");
  const pad = t.length % 4 ? "=".repeat(4 - (t.length % 4)) : "";
  const bin = atob(t + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function receiptKeyMaterial(env) {
  const raw = env && env.RECEIPT_SIGNING_KEY;
  if (!raw) return null;
  if (receiptKmCache && receiptKmCache.raw === raw) return receiptKmCache;
  try {
    const jwk = typeof raw === "string" ? JSON.parse(raw) : raw;
    const alg = { name: "Ed25519" };
    const privateKey = await crypto.subtle.importKey(
      "jwk", jwk, alg, true, ["sign"]);
    const publicKey = await crypto.subtle.importKey(
      "jwk", { kty: jwk.kty, crv: jwk.crv, x: jwk.x }, alg, true, ["verify"]);
    const km = {
      raw, privateKey, publicKey,
      kid: jwk.kid || (SERVER_INFO.name + "-1"),
      publicX: jwk.x,
      validFrom: jwk.valid_from || null,
    };
    receiptKmCache = km;
    return km;
  } catch {
    return null;
  }
}

function receiptsLive(env) {
  return !!(RECEIPTS_ENABLED && env && env.RECEIPT_SIGNING_KEY && env.TOOL_STATS);
}

async function receiptGenesis() {
  return fleetSha256Hex("fleet-receipts-genesis:" + REGISTRY_NAME);
}

// Writes one receipt for a finished tools/call. Returns the metadata
// block for the result's _meta, or null when receipts are off or the
// write failed (the failure marks the chain degraded on /health).
async function writeReceipt(env, fields) {
  if (!receiptsLive(env)) return null;
  try {
    const km = await receiptKeyMaterial(env);
    if (!km) { receiptsDegraded = true; return null; }
    const stub = env.TOOL_STATS.get(env.TOOL_STATS.idFromName("global"));
    const body = { ...fields, kid: km.kid };
    const res = await stub.fetch("https://tool-stats/receipt-reserve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) { receiptsDegraded = true; return null; }
    const { receipt_hash } = await res.json();
    const sigBuf = await crypto.subtle.sign(
      { name: "Ed25519" }, km.privateKey,
      new TextEncoder().encode(receipt_hash));
    const sig = b64urlEncode(sigBuf);
    const att = await stub.fetch("https://tool-stats/receipt-attach", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ receipt_id: fields.receipt_id, sig }),
    });
    if (!att.ok) { receiptsDegraded = true; return null; }
    return {
      receipt_id: fields.receipt_id,
      receipt_hash,
      kid: km.kid,
      lookup: `https://restaurant-risk-mcp.jzeichner.workers.dev/receipts/${fields.receipt_id}`,
      verify: `https://restaurant-risk-mcp.jzeichner.workers.dev/receipts/verify`,
    };
  } catch {
    receiptsDegraded = true;
    return null;
  }
}

// Attaches a receipt to a tools/call result (as result._meta.receipt)
// when receipts are live. Best-effort by design: any failure leaves
// the caller's result untouched and degrades /health instead.
async function maybeReceipt(env, o) {
  if (!RECEIPTS_ENABLED) return;
  try {
    const payload = payloadOf(o.result);
    const fallbackText = (o.result && o.result.content &&
      o.result.content[0] && o.result.content[0].text) || "";
    const resultHash = await fleetSha256Hex(
      canonicalJson(payload !== null ? payload : fallbackText));
    let freshness;
    if (payload && payload.generated_at) {
      freshness = { generated_at: payload.generated_at, data: payload.data || null };
    } else {
      let block = null;
      try { block = await dataBlockSafe(env); } catch { /* stamp only */ }
      freshness = { generated_at: new Date().toISOString(), data: block };
    }
    const meta = await writeReceipt(env, {
      receipt_id: uuidv7(),
      server: REGISTRY_NAME + "@" + SERVER_INFO.version,
      chassis: CHASSIS_VERSION,
      ts: new Date().toISOString(),
      requester_key_id: o.keyHash || "anon",
      auth_tier: o.keyed && o.auth ? o.auth.tier : "anon",
      tool: o.name,
      args_hash: await fleetSha256Hex(canonicalJson(o.args || {})),
      result_state: o.state,
      result_hash: resultHash,
      data_source: SOURCE,
      data_freshness: freshness,
      policy_result: o.policy,
    });
    if (meta) {
      o.result._meta = { ...(o.result._meta || {}), receipt: meta };
    }
  } catch {
    receiptsDegraded = true;
  }
}

async function receiptGetStored(env, id) {
  const stub = env.TOOL_STATS.get(env.TOOL_STATS.idFromName("global"));
  const res = await stub.fetch(
    "https://tool-stats/receipt-get?id=" + encodeURIComponent(id));
  if (!res.ok) return null;
  const body = await res.json().catch(() => null);
  return body && body.receipt ? body.receipt : null;
}

async function receiptGetByHash(env, hash) {
  const stub = env.TOOL_STATS.get(env.TOOL_STATS.idFromName("global"));
  const res = await stub.fetch(
    "https://tool-stats/receipt-get?hash=" + encodeURIComponent(hash));
  if (!res.ok) return null;
  const body = await res.json().catch(() => null);
  return body && body.receipt ? body.receipt : null;
}

// POST /receipts/verify: verifies a receipt document the caller
// already holds. Unauthenticated by design (it verifies documents,
// it does not disclose them).
async function receiptVerify(env, receipt) {
  const km = await receiptKeyMaterial(env);
  if (!km) return null;
  const out = {
    receipt_id: receipt && receipt.receipt_id || null,
    valid: false,
    signature_valid: false,
    hash_valid: false,
    stored_hash_matches: null,
    chain_intact_to: null,
    chain_anchor: null,
    stored: false,
  };
  if (!receipt || typeof receipt !== "object" || !receipt.receipt_hash) return out;
  const { receipt_hash, sig, ...rest } = receipt;
  const recomputed = await fleetSha256Hex(canonicalJson(rest));
  out.hash_valid = recomputed === receipt_hash;
  if (sig) {
    try {
      out.signature_valid = await crypto.subtle.verify(
        { name: "Ed25519" }, km.publicKey, b64urlDecode(sig),
        new TextEncoder().encode(receipt_hash));
    } catch { out.signature_valid = false; }
  }
  // Chain walk over the stored copy, link by link, as far as the
  // stored chain reaches.
  const stored = await receiptGetStored(env, receipt.receipt_id);
  if (stored) {
    out.stored = true;
    out.stored_hash_matches = stored.receipt_hash === receipt.receipt_hash;
    const genesis = await receiptGenesis();
    let cur = stored;
    let guard = 0;
    while (cur && guard < 500) {
      guard += 1;
      out.chain_intact_to = cur.receipt_id;
      out.chain_anchor = cur.prev_hash;
      if (cur.prev_hash === genesis) break;
      const prev = await receiptGetByHash(env, cur.prev_hash);
      if (!prev) break;
      cur = prev;
    }
  }
  // A receipt is valid only when the body recomputes to its claimed
  // hash, the signature covers that hash, and (when a stored copy
  // exists) the document is the stored receipt, not an edited copy.
  out.valid = !!(out.hash_valid && out.signature_valid &&
    (!out.stored || out.stored_hash_matches));
  return out;
}

// ---------------------------------------------------------------------------
// Trust page (GET /trust): everything on it is read or run at request
// time. The golden sample is the server's configured golden tool call
// (config "golden": {tool, args}), executed live for this page.
// ---------------------------------------------------------------------------

async function trustPage(env) {
  let data = null;
  try { data = await loadData(env); } catch { data = null; }
  let block = null;
  try { block = data ? dataBlock(data) : await dataBlockSafe(env); }
  catch { block = null; }

  const toolRows = Object.entries(TOOLS).map(([name, t]) => {
    const ex = t.example
      ? `<br>Example call: <code>${escHtml(name)} ${escHtml(t.example)}</code>`
      : "";
    return `<li><strong>${escHtml(name)}</strong>: ${escHtml(t.title || name)}.${ex}</li>`;
  }).join("\n");

  let goldenHtml = "<p>No golden sample is configured for this server.</p>";
  if (GOLDEN && GOLDEN.tool && TOOLS[GOLDEN.tool]) {
    try {
      const result = await TOOLS[GOLDEN.tool].run(
        GOLDEN.args || {}, data,
        { env, auth: null, authStatus: "trust_page_sample" });
      const blocks = (result && result.content) || [];
      const main = blocks[0] && blocks[0].text ? blocks[0].text : "";
      const src = blocks[1] && blocks[1].text ? blocks[1].text : SOURCE_LINE;
      goldenHtml =
        `<p>Tool <code>${escHtml(GOLDEN.tool)}</code> called with ` +
        `<code>${escHtml(JSON.stringify(GOLDEN.args || {}))}</code> when ` +
        `this page was generated:</p>\n<pre>${escHtml(main.slice(0, 4000))}</pre>\n` +
        `<p>${escHtml(src)}</p>`;
    } catch (e) {
      goldenHtml =
        `<p>The sample call (${escHtml(GOLDEN.tool)}) failed when this ` +
        `page was generated: ${escHtml(e.message)}</p>`;
    }
  }

  const receiptsHtml = RECEIPTS_ENABLED
    ? `<p>Receipts are enabled on this server: every tool result carries a ` +
      `<code>receipt_id</code> and <code>receipt_hash</code> in its metadata. ` +
      `Signing keys: <a href="/.well-known/receipt-keys.json">/.well-known/receipt-keys.json</a>. ` +
      `Verify a receipt you hold: POST to <code>/receipts/verify</code>. ` +
      `Look up one of your own receipts: GET <code>/receipts/{receipt_id}</code> ` +
      `with your fleet key.</p>`
    : `<p>Receipts are not enabled on this server.</p>`;

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escHtml(SEO_TITLE || (SERVER_INFO.title + ": trust page"))}</title>
<meta name="description" content="${escHtml(SEO_DESCRIPTION || CARD_DESCRIPTION)}">
<meta name="robots" content="index, follow">
<link rel="canonical" href="https://restaurant-risk-mcp.jzeichner.workers.dev/trust">
<script type="application/ld+json">${trustJsonLd()}</script>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
body { font-family: system-ui, sans-serif; margin: 2rem auto; max-width: 52rem; padding: 0 1rem; line-height: 1.5; }
pre { background: #f4f4f4; padding: 1rem; overflow-x: auto; font-size: 0.85em; }
code { font-size: 0.95em; }
</style>
</head>
<body>
<h1>${escHtml(SERVER_INFO.title)}</h1>
<p>Trust page. Everything on this page is read from the live server or run live when the page is generated. Page generated at ${escHtml(new Date().toISOString())}.</p>

<h2>Server</h2>
<ul>
<li>Registry name: <code>${escHtml(REGISTRY_NAME)}</code></li>
<li>Server version: ${escHtml(SERVER_INFO.version)}. Fleet chassis: v${escHtml(CHASSIS_VERSION)}.</li>
<li>MCP endpoint: <code>${escHtml(MCP_ENDPOINT)}</code></li>
<li>Health: <a href="/health">/health</a> (this page rendering means the server is up).</li>
<li>Server card: <a href="/server-card">/server-card</a>. Agent summary: <a href="/llms.txt">/llms.txt</a>.</li>
</ul>

<h2>Data</h2>
<p>${escHtml(SOURCE_LINE)}</p>
<pre>${escHtml(JSON.stringify(block, null, 2))}</pre>

<h2>Tools and worked examples</h2>
<ul>
${toolRows}
</ul>

<h2>Live sample result</h2>
${goldenHtml}

<h2>Privacy</h2>
<p><a href="/privacy">/privacy</a></p>

<h2>Receipts</h2>
${receiptsHtml}

<h2>Access</h2>
<p>Anonymous callers get ${ANON_DAILY_CAP} tool calls per day. A free API key raises the limit to ${KEYED_DAILY_CAP} per day. ${escHtml(FLEET_KEY_SENTENCE)} Sign up at <a href="${escHtml(KEY_SIGNUP_URL)}">${escHtml(KEY_SIGNUP_URL)}</a> and send the key as an Authorization: Bearer header.</p>
</body>
</html>`;
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, max-age=120",
    },
  });
}

// ---------------------------------------------------------------------------
// HTTP entry
// ---------------------------------------------------------------------------

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-Id",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, MCP-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};

function withCors(res) {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v);
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

function jsonWithType(payload, contentType, extraHeaders) {
  return new Response(JSON.stringify(payload, null, 2), {
    headers: { "Content-Type": contentType, ...(extraHeaders || {}) },
  });
}

async function indexPayload(env) {
  return {
    name: `${SERVER_INFO.title} — MCP Server`,
    chassis_version: CHASSIS_VERSION,
    description: CARD_DESCRIPTION,
    mcp_endpoint: MCP_ENDPOINT,
    protocol: `MCP over Streamable HTTP (JSON-RPC 2.0), protocols ${SUPPORTED_PROTOCOL_VERSIONS.join(", ")}`,
    tools: Object.keys(TOOLS),
    tier: `free: ${ANON_DAILY_CAP} anonymous tool calls/day, ${KEYED_DAILY_CAP}/day with a free API key`,
    server_card: `https://${"restaurant-risk-mcp.jzeichner.workers.dev"}/server-card`,
    ai_catalog: `https://${"restaurant-risk-mcp.jzeichner.workers.dev"}/.well-known/ai-catalog.json`,
    llms_txt: `https://${"restaurant-risk-mcp.jzeichner.workers.dev"}/llms.txt`,
    trust_page: `https://${"restaurant-risk-mcp.jzeichner.workers.dev"}/trust`,
    receipts: RECEIPTS_ENABLED ? "enabled on this server" : "not enabled on this server",
    human_page: HUMAN_URL,
    data: await dataBlockSafe(env),
  };
}

export default {
  async fetch(request, env, cfCtx) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (request.method === "GET" && path === "/admin/tool-stats") {
      // Fleet admin gate: X-Admin-Secret must match the ADMIN_SECRET
      // worker secret. Fails closed when unset.
      const secret = request.headers.get("X-Admin-Secret") || "";
      if (!env.ADMIN_SECRET || secret !== env.ADMIN_SECRET || !env.TOOL_STATS) {
        return withCors(Response.json({ error: "forbidden" }, { status: 403 }));
      }
      const stub = env.TOOL_STATS.get(env.TOOL_STATS.idFromName("global"));
      const res = await stub.fetch("https://tool-stats/read");
      const body = await res.json().catch(() => ({}));
      return withCors(Response.json({
        server: SERVER_INFO.name, version: SERVER_INFO.version,
        chassis: CHASSIS_VERSION, ...body,
      }));
    }
    if (request.method === "GET" && path === "/health") {
      return withCors(Response.json({ ok: true, server: SERVER_INFO.name, version: SERVER_INFO.version, chassis: CHASSIS_VERSION, receipts: !RECEIPTS_ENABLED ? "disabled" : receiptsDegraded ? "degraded" : (env && env.RECEIPT_SIGNING_KEY ? "live" : "absent") }));
    }
    if (request.method === "GET" && (path === "/server-card" || path === "/mcp/server-card")) {
      return withCors(jsonWithType(serverCard(), "application/mcp-server-card+json", {
        "Cache-Control": "public, max-age=3600",
      }));
    }
    if (request.method === "GET" && path === "/.well-known/ai-catalog.json") {
      return withCors(jsonWithType(aiCatalog(), "application/ai-catalog+json", {
        "Cache-Control": "public, max-age=300",
      }));
    }
    if (request.method === "GET" && path === "/.well-known/glama.json") {
      return withCors(jsonWithType(glamaJson(), "application/json", {
        "Cache-Control": "public, max-age=300",
      }));
    }
    if (request.method === "GET" && (path === "/.well-known/skills/index.json" || path === "/.well-known/agent-skills/index.json")) {
      if (!SKILLS.length) return withCors(Response.json({ error: "no skills published" }, { status: 404 }));
      return withCors(Response.json(await skillsWellKnownIndex(url.origin), {
        headers: { "Cache-Control": "public, max-age=300" },
      }));
    }
    const skillMdMatch = /^\/.well-known\/(?:skills|agent-skills)\/([a-z0-9][a-z0-9-]*)\/SKILL\.md$/.exec(path);
    if (request.method === "GET" && skillMdMatch) {
      const sk = SKILLS.find((x) => x.name === skillMdMatch[1]);
      if (!sk) return withCors(Response.json({ error: "unknown skill" }, { status: 404 }));
      return withCors(new Response(sk.content, {
        headers: { "Content-Type": "text/markdown; charset=utf-8", "Cache-Control": "public, max-age=300" },
      }));
    }
    if (request.method === "GET" && (path === "/privacy" || path === "/privacy/")) {
      if (!PRIVACY) return withCors(new Response("privacy page not published for this server", { status: 404 }));
      return withCors(new Response(PRIVACY, {
        headers: { "Content-Type": "text/markdown; charset=utf-8" },
      }));
    }
    if (request.method === "GET" && path === "/robots.txt") {
      return withCors(new Response(robotsTxt(), {
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=300" },
      }));
    }
    if (request.method === "GET" && path === "/sitemap.xml") {
      return withCors(new Response(sitemapXml(), {
        headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=300" },
      }));
    }
    if (request.method === "GET" && path === "/.well-known/mcp/server-card.json") {
      if (WELLKNOWN_CARD) {
        return withCors(jsonWithType(WELLKNOWN_CARD, "application/json", {
          "Cache-Control": "public, max-age=3600",
        }));
      }
      return withCors(jsonWithType(serverCard(), "application/mcp-server-card+json", {
        "Cache-Control": "public, max-age=3600",
      }));
    }
    if (request.method === "GET" && path === "/llms.txt") {
      return withCors(new Response(llmsTxt(), {
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=300" },
      }));
    }
    if (request.method === "GET" && (path === "/" || path === "/mcp")) {
      return withCors(Response.json(await indexPayload(env || {}), {
        headers: { "Cache-Control": "public, max-age=300" },
      }));
    }
    if (request.method === "GET" && path === "/trust") {
      return withCors(await trustPage(env || {}));
    }
    if (request.method === "GET" && path === "/.well-known/receipt-keys.json") {
      const km = RECEIPTS_ENABLED ? await receiptKeyMaterial(env || {}) : null;
      if (!km) {
        return withCors(Response.json({ error: "receipts not enabled on this server" }, { status: 404 }));
      }
      return withCors(jsonWithType({
        keys: [{
          kid: km.kid, alg: "Ed25519", public_key: km.publicX,
          valid_from: km.validFrom,
        }],
      }, "application/json", { "Cache-Control": "public, max-age=300" }));
    }
    const receiptIdMatch = /^\/receipts\/([0-9a-fA-F-]{36})$/.exec(path);
    if (request.method === "GET" && receiptIdMatch) {
      if (!receiptsLive(env || {})) {
        return withCors(Response.json({ error: "receipts not enabled on this server" }, { status: 404 }));
      }
      const rec = await receiptGetStored(env, receiptIdMatch[1]);
      if (!rec) {
        return withCors(Response.json({ error: "receipt not found" }, { status: 404 }));
      }
      // A receipt is evidence about its requester: readable by the
      // fleet key that made the call (hash match) or the operator.
      const adminOk = !!(env.ADMIN_SECRET &&
        (request.headers.get("X-Admin-Secret") || "") === env.ADMIN_SECRET);
      let keyOk = false;
      const rawKey = extractBearerKey(request);
      if (rawKey && rawKey.startsWith(KEY_PREFIX)) {
        keyOk = (await hashKey(rawKey)) === rec.requester_key_id;
      }
      if (!adminOk && !keyOk) {
        return withCors(Response.json({
          error: "forbidden: present the fleet key that made this call, or the admin secret",
        }, { status: 403 }));
      }
      return withCors(Response.json(rec));
    }
    if (request.method === "POST" && path === "/receipts/verify") {
      if (!receiptsLive(env || {})) {
        return withCors(Response.json({ error: "receipts not enabled on this server" }, { status: 404 }));
      }
      let vbody;
      try { vbody = await request.json(); } catch {
        return withCors(Response.json({ error: "invalid json" }, { status: 400 }));
      }
      const vout = await receiptVerify(env || {}, vbody && vbody.receipt);
      if (!vout) {
        return withCors(Response.json({ error: "receipts not enabled on this server" }, { status: 404 }));
      }
      return withCors(Response.json(vout));
    }
    if (request.method === "POST" && (path === "/" || path === "/mcp")) {
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      if (rateLimited(ip)) {
        return withCors(Response.json(rpcError(null, -32002, "rate limit exceeded (free tier)"), { status: 429 }));
      }
      let body;
      try {
        body = await request.json();
      } catch {
        return withCors(Response.json(rpcError(null, -32700, "parse error"), { status: 400 }));
      }
      const ctx = {
        request,
        env: env || {},
        authCache: new Map(),
        waitUntil: cfCtx && typeof cfCtx.waitUntil === "function"
          ? cfCtx.waitUntil.bind(cfCtx) : null,
      };
      const messages = Array.isArray(body) ? body : [body];
      const responses = [];
      for (const msg of messages) {
        const out = await handleRpc(msg, env || {}, ctx);
        if (out) responses.push(out);
      }
      if (!responses.length) return withCors(new Response(null, { status: 202 }));
      return withCors(Response.json(Array.isArray(body) ? responses : responses[0]));
    }
    return withCors(Response.json({ error: "not found" }, { status: 404 }));
  },
};
