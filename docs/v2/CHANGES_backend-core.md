# Backend core (WP1, WP2, WP7): changes, contracts, handoff

Branch `v2/wp-backend-core`. Builder A. Nothing here is deployed or applied anywhere (prod was only read,
with read-only SQL, to copy the v1 schema into `supabase/tests/sql/01_v1_schema.sql`).

## Migrations (final order, `supabase/migrations/`)

| File | From | Notes |
|---|---|---|
| `20261128000001_v2_shop_auth.sql` | draft 001 | see changes below |
| `20261128000002_v2_categories_host_controls.sql` | draft 002 | |
| `20261128000003_v2_offers_codes.sql` | draft 003 | |
| `20261128000004_v2_orders_redemptions.sql` | draft 004 | unchanged apart from header |
| `20261128000005_v2_ledger_billing_payouts.sql` | draft 005 | RLS on `app_private.payout_account` |
| `20261128000006_v2_claim_and_metrics.sql` | draft 006 | |
| `20261128000007_v2_retention_cron.sql` | draft 007 | |
| `20261128000008_v2_backend_rpc.sql` | new | RPC layer for admin, webhooks, jobs, gdpr |
| `20261128000010_v2_metrics_rollup_offer_engine.sql` | builder B draft 010 | copied unchanged except the header; replaces 006's `fn_refresh_daily_metrics`, re-points the rollup cron job |

`supabase/migrations_v2_draft/` was moved (git rename) to `supabase/migrations/`.
All files apply cleanly in this order on a copy of the prod schema and re-apply without changes.

### Changes vs the SCOPE drafts
- **001**: `refresh_lock_until` column replaced by table `app_private.token_lease` (so the very first token
  exchange, when no token row exists yet, is leased too); `fn_try_token_lease(shop_id, seconds, holder)` now
  upserts that table. Added `shop_token.last_used_at` (keepalive), `t_webhook_receipt.locked_until`
  (processing lease, so concurrent duplicate deliveries are processed once), `idx_webhook_shop`,
  `t_shop_install.is_dev_store` (builder B request) and `t_shop_install.profile_refreshed_at`. RLS enabled on
  `app_private` tables too.
- **002**: legacy category backfill maps free text to codes (`jewellery -> jewelry_watches`,
  `beauty -> beauty_skincare`, `fitness -> fitness_sports`, plus common synonyms; unmapped stays `{}`). The
  raw copy in the draft would have failed the category check, or (in B's harness) stored invalid codes that
  the competitor rule can never match. `is_demo = true` for brands named `... (Demo)`.
  `fn_check_categories` gets `search_path` and is revoked from API roles. `t_host_settings.max_offers` default
  6 -> 5 (admin UI offers 1 to 5; check constraint still 1..12).
- **003**: copies the shared deal code into legacy claims (`t_coupon_allocation.code`); raises a clear
  error before creating `uq_alloc_one_per_order` if v1 data has two claims for one order (prod: 1 claim total).
- **006**: `fn_claim_offer` crashed for every shared-code deal (`record "v_code" is not assigned yet`); now
  uses scalar variables. Rollup syntax error (`::date day`) fixed and explicit UTC bounds (010 supersedes the
  rollup anyway). `fn_claim_offer` / `fn_refresh_daily_metrics` granted to `service_role` only.
  **v1 hardening**: on prod `fn_allocate_coupon` is executable by `anon` and `authenticated` (Supabase default
  grants), so anyone with the anon key can call it through PostgREST and skip the api's consent/email checks.
  006 revokes it from them (the api uses the service role, so v1 behaviour is unchanged). Consider applying
  this revoke on its own earlier.
- **007**: `pg_net` creation guarded (absent in local Postgres; always present on Supabase). Schedules
  `shoperks_token_keepalive` (daily 21:17 UTC) and `shoperks_webhook_retry` (every 5 min) via `pg_net`, URL of
  the prod `jobs` function, header `x-jobs-secret` from Vault secret `jobs_secret`. Purge also clears v1
  order first/last names. Purge revoked from API roles.

## RPCs in 008 (service_role only)
`fn_shop_token_get/put/lease/release/delete`, `fn_tokens_for_keepalive`, `fn_shop_session_upsert`,
`fn_shop_profile_set`, `fn_shop_uninstalled`, `fn_shop_scopes_update`, `fn_host_status`, `fn_admin_bootstrap`,
`fn_webhook_receive/finish/retry_claim`, `fn_gdpr_log/processed`, `fn_customer_redact`, `fn_shop_redact`.
Ciphertext crosses PostgREST as base64 text and is stored as `bytea`.

`fn_host_status(shop_domain) -> (status, shop_id)`: `host_unknown` (never installed, uninstalled, redacted),
`host_disabled`, `ok`. Builder B may use it; B's `fn_offer_context` already checks `uninstalled_at`.

## Edge functions
| Function | Files | Auth | Deploy flag |
|---|---|---|---|
| `admin` | `admin/index.ts` (thin), `admin/handler.ts` | Shopify ID token | `--no-verify-jwt` |
| `webhooks` | `webhooks/index.ts`, `webhooks/handler.ts` | HMAC | `--no-verify-jwt` |
| `jobs` | `jobs/index.ts`, `jobs/handler.ts` | `x-jobs-secret` (constant time) | `--no-verify-jwt` |
| `gdpr` | `gdpr/index.ts`, `gdpr/handler.ts` | HMAC (fail closed) | already live (v1); new version needs 008 first |

Edge secrets needed: `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`, `TOKEN_ENC_KEY` (32 random bytes, base64),
`JOBS_SECRET` (same value as Vault `jobs_secret`), optional `SHOPIFY_REQUIRED_SCOPES` (U1 empty).

Toml (this branch only): `embedded = true`, `application_url = https://www.shoperks.in/app`,
`use_legacy_install_flow = false`, redirect URL `/app`, webhook subscription `app/uninstalled` +
`app/scopes_update` to `/functions/v1/webhooks`.

## /bootstrap response (matches SCOPE 6.1 plus the admin UI README)
```
{ shop: {domain, name, currency, timezone, categories: string[]},
  isDevStore: bool,
  roles: {host: true, advertiser: bool},
  onboarding: {step: 1|2|3, blockSeen, hasCategories, live},
  health: "live" | "waiting" | "not_added",
  settings: {offersEnabled, allowSameCategory, approvalMode, maxOffers, blockedCategories},
  summary30d: {from, to, impressions, clicks, serves, claims, verifiedClaims, redemptions, clickRate, claimRate},
  scopes: {granted: [], missing: []} }
```
- `onboarding.step` is derived: 1 = no category, 2 = category saved, 3 = `onboarding_step >= 3` stored.
- `onboarding.live` requires at least one category (lead decision: a host with no categories sees no offers).
- `health`: `live` if impressions in the last 30 days, `waiting` if the editor preview ping set
  `block_seen_at` but no impressions yet, `not_added` otherwise. `missing` is never returned.
- Rates use the same rule as B's `api/lib/metrics.ts` (0..1, 4 decimals, null on zero denominator). The
  summary sums `t_daily_metrics` directly in the same RPC (one round trip). The follow-up builder may switch
  it to B's `getMetrics` once that module moves to `_shared/`.
- First open (and once a day) the shop profile is read from Shopify (`shop { id name currencyCode
  ianaTimezone plan { partnerDevelopment } }`) and stored, including `is_dev_store`.
- Every authenticated admin request upserts `t_shop_install` (`fn_shop_session_upsert`), creates the
  `t_host_settings` row, and clears `uninstalled_at` / `redacted_at` on reinstall. Ingest and px no longer
  create shop rows (builder B), so this is the only place shops are created. Categories are written by
  `POST /onboarding/category` (follow-up builder).
- Token exchange failure does not fail bootstrap (logged; retried on the next request).
- 401 responses are `{"error":"invalid_session"}` with `X-Shopify-Retry-Invalid-Session-Request: 1`.

## Reusing `_shared/` (for the follow-up builder: /onboarding/*, /categories, /host/settings, /host/brands*, /metrics)
Add a route to `routes` in `admin/handler.ts` (or pass your own table to `handleAdmin`):
```ts
routes["PUT /host/settings"] = async (ctx) => {
  const patch = await ctx.body();            // JSON object, max 16 KB, throws on invalid JSON
  // ctx.shop, ctx.shopId come only from the verified ID token. Never trust a shop in the body.
  // ctx.graphql(query, vars) calls the Admin API with a valid expiring offline token (exchanged if needed).
  // ctx.deps.db.rpc("fn_x", {...}) calls any service_role RPC (add new SQL functions in a new migration).
  return json(result);                        // from _shared/http.ts; errors: errorJson("code", status)
};
routes["PUT /host/brands/:brandId"] = async (ctx, params) => { /* params.brandId */ };
```
| Module | Use |
|---|---|
| `idtoken.ts` | `verifyIdToken(token, {apiKey, apiSecret})`, `bearerToken(header)`, `IdTokenError.code` |
| `hmac.ts` | `verifyShopifyWebhook`, `timingSafeEqual`, `sha256Hex` (same contact hash as the api) |
| `crypto.ts` | `importAesKey`, `encryptToBase64` / `decryptFromBase64` (AES-256-GCM, optional AAD) |
| `tokens.ts` | `TokenService.getAccessToken(shop, shopId, {idToken?, requiredScopes?})`, `refreshNow`, `missingScopes` |
| `shopify.ts` | `shopifyGraphql(shop, token, query, vars)` with throttle-aware retry, `SHOPIFY_API_VERSION = 2026-10` |
| `metafield.ts` | `setConfigMetafield(ctx.graphql, shopGid, enabled)`: `$app:shoperks` / `config` / json `{"enabled":bool}` (contract with B's extension). Shop gid is `t_shop_install.shop_gid` (stored by bootstrap). |
| `db.ts` | `BackendDb` typed RPC wrappers, `supabaseRpc(client)` |
| `http.ts` | `json`, `errorJson`, `subPath`, `logError` (no payloads/PII in logs) |
| `shop.ts` | `normalizeShopDomain`, `shopHandle` (for the checkout editor deep link) |
| `webhook_process.ts` | topic processing shared by `webhooks` and `jobs/webhook_retry`; add U2 order topics here |

Testing new routes: see `supabase/tests/db/admin.test.ts` (fake ID tokens, fake Shopify, real local DB).

## WP7 retention and compliance
- `fn_purge_expired_contacts()` daily 20:45 UTC: claim email, name and contact hash nulled at 12 months
  (claim rows kept); webhook receipts deleted at 30 days; ingest payloads cleared at 90 days; events deleted at
  25 months; processed gdpr payloads redacted at 90 days; old v1 order PII nulled.
- `customers/redact`: nulls email, name and contact hash on claims matched by email or by sha256(email), and v1
  order PII of the shop's brand.
- `shop/redact`: deletes token, lease, payout account, host settings, brand rules, category blocks, host
  orders, advertiser budget, webhook receipts; clears ingest payloads; nulls buyer contacts of claims from that
  store; deactivates the shop's brand; scrubs the shop profile and sets `redacted_at`. Keeps aggregate metrics
  and (U3) ledger/payout/billing rows for accounting.
- `portal-site/rewards-privacy.html`: draft rewritten for U1 (marked DRAFT in an HTML comment; publish with U1
  after founder review).

## For builder B
- 006 compile error, `fn_claim_offer` shared-mode crash, category backfill and `is_demo` are fixed here; drop
  `DRAFT_PATCHES` once you test against `supabase/migrations/`.
- `t_shop_install.is_dev_store` exists (set by bootstrap).
- New host settings rows default `max_offers = 5`; `selection.ts` `DEFAULT_SETTINGS.maxOffers` is 6.
- The one-claim-per-order index breaks the v1 `fn_allocate_coupon` path for a second deal on the same order
  (the v1 api would 500), so the U1 api must ship with these migrations (as SCOPE 5 says).
