# Offer engine (WP5 + WP6 backend): changes, requests, handoff

Branch `v2/wp-offer-engine`. Builder B. Nothing here is deployed or applied anywhere.

## What changed

| Area | Files |
|---|---|
| Selection (pure, SCOPE 7.1) | `supabase/functions/api/lib/selection.ts` |
| API logic (framework-free) | `supabase/functions/api/lib/handlers.ts` |
| Deno handler (thin) | `supabase/functions/api/index.ts` (v6) |
| Metrics query module | `supabase/functions/api/lib/metrics.ts` |
| SQL (draft) | `supabase/migrations_v2_draft/010_metrics_rollup_offer_engine.sql` |
| Extension | `shopify-app/extensions/thank-you-perks/src/ThankYou.jsx`, `shopify.extension.toml` |
| Portal | `portal-site/rewards.html` (already-claimed state, ingest without invented amount) |
| Tests | `supabase/functions/api/test/*`, `shopify-app/test/thankyou.test.mjs` |

### Behaviour vs live v1
- `+100` same-category boost removed. Same-category brands hidden by default; opt-in ranks them last (tier 1).
- `/offers` and `/claim` require `pid` (400 `pid_required`). `/offers` returns `reason` (`host_unknown`, `host_disabled`, `host_no_category`, `no_eligible`) and `claimed` when the order already claimed.
- `/claim`: one claim per order, host attribution, eligibility re-check; 409 `already_claimed` carries `claimed:{code,title,brand,validTill}`; 409 `not_available` when the deal is not eligible for this host; 404 `deal_not_available` for an unknown host.
- `/px`: 302 to the gift icon; `preview=1` or no / `0` order sets `block_seen_at` only; real order logs one impression with `host_shop_id` (race-safe). amount/currency/code ignored.
- `/ingest` and `/px` no longer create `t_shop_install` rows (anyone could invent hosts). Amount is optional; a later ingest fills a missing amount but never overwrites one.
- `/track` stamps `host_shop_id`; refuses `impression`, `coupon_allocated`, `redemption` from the browser.
- Deploy order when the time comes: migrations 001..007 + 010, then `api`, then portal, then extension. The portal and api must ship together (pid required).

### 010 (owned by builder B, apply after 006 and 007)
`fn_offer_context`, `fn_record_serves`, `fn_api_ingest`, `fn_api_px`, `fn_api_track`, `fn_refresh_daily_metrics` (replaces 006), `t_metrics_rollup_state` + `fn_metrics_rollup_tick`, `fn_metrics_rows`. All revoked from anon/authenticated. Rollup fixes vs 006: compiles; impressions/clicks count an order once ever (first event), not once per day; explicit UTC bounds (006 compared timestamptz with date in the session time zone); the tick also refreshes old days touched by late verifications, confirmations and reversals (006's today+yesterday schedule never revisits them). If `pg_cron` exists, 010 re-points job `shoperks_metrics_rollup` to `fn_metrics_rollup_tick()`.

## Requests to builder A (schema and lifecycle)
1. **006 does not compile**: `(created_at at time zone 'utc')::date day` needs `as day`.
2. **006 `fn_claim_offer` fails for every shared-code deal** (all U1 claims): `record "v_code" is not assigned yet`. Fix: `select null::bigint as id, null::text as code into v_code;` before the unique-code branch. Tests patch 1 and 2 in memory only (`test/helpers.mjs`, `DRAFT_PATCHES`).
3. **002 backfill writes invalid categories**: prod brands have `jewellery`, `beauty`, `fitness` (checked read-only); the backfill runs before the trigger exists, so they land unchecked and never match host codes, which means the competitor rule cannot hide them. Please map `jewellery -> jewelry_watches`, `beauty -> beauty_skincare`, `fitness -> fitness_sports`, and set `is_demo = true` on the three `(Demo)` brands (otherwise demo deals reach real buyers).
4. **Add `t_shop_install.is_dev_store boolean not null default false`**, set by bootstrap from `shop.plan.partnerDevelopment`. Demo deals show only on dev stores. `fn_offer_context` reads it via `to_jsonb(row)` so it works before and after the column exists.
5. **Bootstrap must upsert `t_shop_install`** (shop_domain, categories, currency) since ingest/px no longer create rows.
6. **`PUT /host/settings`** must write metafield namespace `$app:shoperks`, key `config`, type `json`, value `{"enabled":true|false}` on the shop. The extension treats a missing metafield as off (strictly opt-in since the U1 review fix H1: only `{"enabled":true}` shows the banner).
7. **`GET /host/brands`** can reuse `evaluateDeal` / `isDealClaimable` from `selection.ts` for `visible` and `reason` so the Brands page and `/offers` never disagree.
8. **`GET /metrics` and `bootstrap.summary30d`**: call `getMetrics(rpc, shopId, url.searchParams)` from `api/lib/metrics.ts` (shopId from the verified ID token). Move the file to `_shared/` if preferred; it has no imports.

## Lead decision (2026-11-28)
- A host with no categories sees NO offers: `/offers` returns `[]` with `reason: "host_no_category"` (UI should prompt the category step); `/claim` answers 409 `not_available`.

## /metrics response shape (for the UI)
`GET /api/admin/metrics?role=host|advertiser&from=YYYY-MM-DD&to=YYYY-MM-DD&groupBy=day|brand|deal` (defaults: host, day, last 30 days to today UTC; max 366 days; 400 `invalid_role|invalid_group_by|invalid_range`).
```
{ role, from, to, groupBy, tz: "UTC",
  totals: Metrics,
  rows: [{ key, label, ...Metrics }] }
Metrics = { impressions, clicks, serves, claims, verifiedClaims, redemptions, reversals,
            redeemedGmv, hostEarnings, advertiserSpend, clickRate, claimRate, redemptionRate }
```
- day: dense, one row per UTC day, `key` = date, `label` null.
- brand / deal: `key` = id as string, `label` = brand name / deal title, sorted by claims desc; `impressions`, `clicks`, `clickRate` null (banner events are host level); row `claimRate` = claims / serves.
- totals: host `clickRate` = clicks/impressions, `claimRate` = claims/clicks; advertiser `claimRate` = claims/serves, `impressions`/`clicks` null.
- Rates are 0..1 with 4 decimals, null when the denominator is 0. `hostEarnings` null for advertisers, `advertiserSpend` null for hosts (both 0 until U3). No host ids or domains ever appear in advertiser responses.

## Tests (local only, Postgres 16 + pg_cron on 127.0.0.1:5437, database `shoperks_test`)
```
cd supabase/functions/api/test && npm install && npm test     # 60 tests (Node 22.18+)
cd shopify-app && npm install && npm test                       # 14 tests
```
Integration update: the harness now reuses builder A's `supabase/tests/lib/pg.ts` (`PGHOST`/`PGPORT`/`PGDATABASE`, refuses Supabase hosts) and applies every FINAL migration in `supabase/migrations/` (001..008, 010, 011) with no in-memory patches (`DRAFT_PATCHES` removed). RPCs run as `service_role`. Start the server with `supabase/tests/run.sh` or `scripts/test-all.sh`. `DEFAULT_SETTINGS.maxOffers` is 5 (UI range 1 to 5).

## Pending (needs dev store or other owners)
- Checkout editor preview really sets `block_seen_at` (implemented + unit tested with fixtures; needs dev store).
- Metafield toggle hides the banner on the next Thank You load (implemented + unit tested; needs dev store and WP4 metafield write; `owner_type` left out of the toml as allowed on 2026-10).
- `extension.editor` detection in the real editor (fallback: placeholder order id `0` also triggers the preview ping).
- `https://www.shoperks.in/gift-icon.png` must be added to the shoperks-website repo before deploy (px redirect target and extension fallback).
- `index.ts` not executed under Deno here (no Deno in the workspace); all logic it calls is tested under Node and type-checked with `tsc --strict`.
- Existing em dashes in `portal-site/rewards.html` copy (title, empty state, dialog title) predate this work and were left because only the already-claimed state is in scope.
