# PRICING: Restaurant Chain Inspection Risk MCP

Positioning: the operator layer between free consumer lookup and
enterprise sales-call SaaS. Diners never pay and are not the market.
Buyers: multi-location operators, franchisees, food-safety
consultants, insurers doing book reviews.

## Incumbent anchors (verified in SWEEP2, 2026-12-28)

- Hazel Analytics: enterprise, custom priced, 250+ brands, sales
  call required. We sell under it, never against it: regional
  chains and franchise groups Hazel does not call on.
- FoodSafe Score API: Free / $29/mo (10K requests) / $99/mo (100K
  requests, webhooks, 24-month history), batch franchise scoring.
  That self-serve tier existing is the willingness-to-pay proof.

## Our tiers

- Anonymous free: 25 tool calls per day (fleet chassis standard).
  Enough to evaluate one chain.
- Free key: 1,000 calls per day across the fleet (fleet chassis
  standard). Enough for a single-unit or tiny group operator.
- Operator tier, $79/mo per brand (under FoodSafe's $99 API tier,
  priced per brand instead of per request): chain reports and
  roster checks for up to 50 locations, risk_alerts monitoring on
  the WRF roster (events grade_drop, violation_increase,
  status_change) via the fleet alerts worker, webhook delivery
  live today, email delivery when the fleet Brevo IP step clears.
- Consultant tier, $249/mo: up to 10 brands, 500 locations, roster
  checks in bulk, quarterly trend packs per location.
- Per-location math for the pitch: a 25-location franchise group on
  the Operator tier pays $3.16 per location per month for
  worst-first chain scoring plus failure alerts. One avoided
  closure-week pays for years of the tier.
- B2B license: $499/mo flat for a regional franchise group or
  consultant platform embedding the tools (see LICENSE-OFFER.md).

## Channels

API.market and MCPize listings (copy in MARKETPLACES.md), the
official MCP Registry, and direct outreach drafts to food-safety
consultants (drafts staged only, no sends without the owner's yes).

## Kill criterion

No operator license interest and under 200 external calls in 60
days: maintenance only. First dollar deadline: 2027-01-31.
