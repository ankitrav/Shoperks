# Shoperks v2 testing (Update 1 and Update 2 through wave 3, integration)

Everything here is local. No command talks to Supabase (project `uaokecumrzewyrtxzxov`), Shopify, Vercel or the dev store.
The staging scripts are tested in dry-run mode only (`GUARD_DRY_RUN=1`); no Shopify, Supabase or Vercel CLI is executed.

## One command

```bash
scripts/test-all.sh                 # every suite, then a summary
SKIP=e2e,ui scripts/test-all.sh     # skip suites: backend, api, extension, ui, e2e
UPDATE_SHOTS=1 scripts/test-all.sh  # also refresh the committed screenshots (docs/v2/ui, docs/v2/e2e)
```

Last run (2026-12-03, branch `v2/integration` after the Update 2 review and re-review fixes, migration 022;
ports via env: PGPORT=5500 E2E_PGPORT=5501 CHECK_PORT=4300 E2E_PORT=4301):

```
  backend    PASS  227/227    (+1: code pool owner check of "taken" codes, review U2 L2; flag seeds all off, L9)
  api        PASS  311/311    (+19 review_u2.db (the reviewer's attack tests, moved from docs/v2/review/tests, none todo);
                               +24 review_u2_fixes.db (incl. re-review R1, R2, R4 with a frozen api v6, R5); +8 pure)
  extension  PASS  43/43
  ui         PASS  117/117 screens, typecheck ok, JS 32.5 KB gzip
  e2e        PASS  18/18 flows   (the e2e server turns the U2 flags on, as after ROLLOUT_U2 step 11)
ALL SUITES PASSED
```
Review fixes: `docs/v2/review/REVIEW_U2.md` "Fix status". Tests that exercise allocation mechanics without a verified host
order call `fn_claim_offer_core`; `fn_claim_offer` itself now refuses unique codes for unverified orders (review U2 M1).
Wave 3 details: `CHANGES_wp11.md`, `CHANGES_wp20-21.md`, `CHANGES_u2_integration.md` section 6. Rollout: `ROLLOUT_U2.md`.
`admin-app/check.mjs` takes `CHECK_PORT` (default 4173) so parallel worktrees do not clash.

Update 2 coverage by builder (details in each `CHANGES_*.md`): WP8 `admin_advertiser.test.ts`, `unit/advertiser.test.ts`;
WP9/10 `unit/wp9_10`, `db/code_pool`, `db/cohort_concurrency`, `db/order_webhooks`, `verified_claim.db` (Shopify is a fake
built from recorded response shapes: `supabase/tests/fixtures/shopify/`, `supabase/tests/lib/fake_admin.ts`); WP17
`targeting.test.mjs` (SCOPE_U2 4.5 cases 17 to 33) and `affinity.db.test.mjs`; WP18/19 `claim_v2.db`,
`email_reminders.db`, `portal_v2`, `unit/u2_portal_email`, `e2e/portal-check.mjs`; integration
`db/u2_integration.test.ts` (WP8 end/replace -> WP9 job voids and deletes codes, cohort in the offer JSON, defaults).
WP11 `advertiser_metrics.db`, `db/admin_metrics_advertiser`; WP20/21 `lift.test.mjs`, `lift_learning.db`; wave 3 integration
`metrics_lift_consistency.db` (advertiser metrics and the lift report agree on one fixture: serves, claims, confirmed orders,
a later refund; the two intended differences, range edge and repeat order, are pinned).
Migrations are checked by sequence number (001..008, 010..021, no gap; 020 advertiser analytics, 021 lift report), applied in
order on the v1 schema and re-applied (every file twice).

e2e Update 2 flows (`e2e/flows.mjs`, real handlers on Node, fake Shopify, mock email): advertiser turns on Publish offers
(terms and learning consent stored with version, text hash in `t_legal_doc`), allows discount codes, saves the brand
(link probe), publishes an offer, staff approves, the code pool job makes the cohort; host order verified by a signed
orders/create webhook (claim answers `order_unverified` before it); buyer claims a unique code (auto-apply link with code
and `sp` token, consent version and hash stored); advertiser order with that code arrives by webhook (redemption
confirmed, attributed `token_and_code`); a full refund reverses both; affinity boost and price-band hide agree between
`/offers` and `/host/brands`; the reminder job sends exactly one mock email and nothing after one-click unsubscribe.

Needs Node 22.18+ (TypeScript by type stripping), `postgresql-16` + `postgresql-16-cron`, Playwright with Chromium
(`PLAYWRIGHT_PATH`, `CHROME_PATH`). Missing `node_modules` are installed with `npm ci`. Logs go to `/tmp/shoperks-test-all.*`.

| Suite | What runs | Database |
|---|---|---|
| backend | `supabase/tests/run.sh`: unit (ID token, HMAC, crypto, shared, **env resolution**) and DB tests (migrations, v1 smoke, claim concurrency, tokens, webhooks/jobs, admin bootstrap, **admin host endpoints**, retention/gdpr, **WP15**: `env_migration.test.ts` (no migration contains a prod identifier; 013 applies in order and re-applies twice; a stub `net.http_post` shows 007 and 013 jobs take the URL from Vault `functions_base` and send nothing without it), `admin_banner.test.ts` (staging writes `"env":"staging"`; misconfigured answers 500 `misconfigured_env` and writes nothing)). See `TESTING_backend-core.md`. | PG16 + pg_cron, `127.0.0.1:5437/shoperks_test`, started if needed |
| api | `supabase/functions/api/test`: selection and metrics units, SCOPE 7.1 cases 1 to 16, px/ingest/track/claim, rollup, portal (jsdom), the independent review tests (`review_u1.db.test.mjs`, moved from `docs/v2/review/tests/`) and the review fix tests (`review_fixes.db.test.mjs`). Built from the FINAL `supabase/migrations/`, RPCs as `service_role`. | same server, same DB (files run serially, each rebuilds it) |
| extension | `shopify-app/test`: Thank You banner render, strictly opt-in metafield, editor preview (marked, renders when not live), gift icon, preview ping, slim px; **WP15** (`thankyou.test.mjs`): endpoint table keyed by the metafield `env` (no key = prod, `"staging"` = staging, anything else or an unfilled staging entry renders nothing, also in the editor; no metafield = plain icon and no ping in the editor); (`staging.test.mjs`): `guard-prod.sh` (every prod identifier refused, `SHOPERKS_I_MEAN_PROD=1`, shopify `--config` and dev-app checks, supabase target ref, vercel project id and folder scan, missing `.env.staging`), `staging-fill.sh` on copies, `build-staging.sh` output has zero prod refs or client ids and staging endpoints (and `portal-site/` untouched), `confirm-prod.mjs`, every npm Shopify script names `--config` and production only behind `:prod` + confirm-prod, both tomls never auto-update URLs | none (temp files only) |
| ui | admin-app `tsc`, production build (fails over 60 KB gzip), mock build, headless check of 19 screens at 1280 and 390 px (console errors, overflow, labels, storage, CLS) | none (mock API) |
| e2e | `e2e/run.sh`, below | own PG16 + pg_cron, `127.0.0.1:5438/shoperks_e2e` |

## Update 2, WP18 + WP19 (portal v2, reminder emails)

Run on 2026-11-28 in the wp18-19 worktree (Postgres on 5444: `PGPORT=5444 PGDIR=/tmp/pg-wp18`, e2e with `E2E_PGPORT=5444`):
```
  backend    PASS  137/137    (+14 unit: links, probe, unsubscribe tokens, senders, reminder template)
  api        PASS  148/148    (+13 claim v2, +15 reminders/unsubscribe/link probe job, +15 portal v2 jsdom)
  extension  PASS  43/43
  ui         PASS  57/57 screens (+18 portal-check: rewards.html and unsubscribe.html at 1280 and 390 px)
  e2e        PASS  10/10 flows
```
Until WP8, WP9, WP10 finalize 014 to 016, the test DB applies those drafts in their place (`supabase/tests/lib/pg.ts`).
Email tests use the mock sender or a fake fetch only. Details: `docs/v2/CHANGES_wp18-19.md`.

## End to end harness (`e2e/`)

`e2e/run.sh` starts Postgres on 5438 (data `/tmp/pg-e2e`), builds the production SPA, starts `e2e/server.ts` on :4180 and
runs `e2e/flows.mjs` with Playwright.

- `server.ts` rebuilds the DB (v1 schema + every migration), seeds 5 partner brands with one INR deal each, and serves:
  `/app/*` (production build from `portal-site/app`), `/api/admin/*` (the real `admin` handler on Node), `/api/px|ingest|offers|track|claim`
  (the real `api` handlers), `/__e2e/token` (fake Shopify ID token signed with a test secret), `/__e2e/state` (what fake Shopify saw:
  token exchanges, metafield writes), `/__e2e/rollup` (runs the pg_cron rollup job once).
- The App Bridge script URL is intercepted and replaced by a stub that only provides `shopify.idToken()`.

Flows (each checks `/offers` for a fresh test order after the UI change):

1. Fresh install lands on the category step; `/offers` answers `host_no_category`; the first `/bootstrap` wrote the banner metafield `{"enabled":false}`.
2. "Skip for now": still only `{"enabled":false}` (banner stays hidden), then Back.
3. Pick Skincare: offers start; same-category (Beta) and uncategorised (Delta) hidden; metafield `{"enabled":true}`.
4. Banner step: a preview px ping (`/api/px?shop&preview=1`, what the extension does in the checkout editor) turns the step green
   through the 5 s `/bootstrap` poll; Continue completes onboarding (step 3, health `waiting`).
5. Offers page: brand list badges come from the server reason codes.
6. Offers off: metafield `$app:shoperks`/`config` = `{"enabled":false}` written; `/offers` answers `host_disabled`.
7. Offers on again: metafield `{"enabled":true}`; offers back.
8. Block Gamma Gifts: gone from `/offers`; `/host/brands` reason `blocked`.
9. Allow same-category shops (save bar): Beta Botanicals shows, always last.
10. Home after a real order (impression, portal view, claim, rollup): live banner, numbers, top partner offer.

Screenshots: `docs/v2/e2e/screenshots/`.

## Admin endpoint contract decisions (integration)

Implemented in `supabase/functions/admin/host.ts` (routes) and migration `20261128000011_v2_admin_host_controls.sql` (RPCs).
Where the UI client (`admin-app/src/api`) and SCOPE 6.1 differ, the UI shape is used unless it breaks a SCOPE rule.

1. **One rule set.** `/host/brands` `visible` and `reason` come from `hostBrandList()` in `api/lib/selection.ts`, which calls the
   same `brandRuleReason()` and `evaluateDeal()` as `/offers`. The candidate query moved into SQL `fn_host_context(host_id)`, used by
   both `fn_offer_context(pid)` (output unchanged) and `fn_host_brand_context(shop_id)`. A DB test and a unit test assert
   "brands visible in the dashboard == brands `/offers` returns" across every host control.
2. **What `visible` means:** a buyer order on this store (shop currency, amount unknown) would be offered this brand, before ranking
   and `maxOffers`. The master on/off is host level and not folded into rows (the UI shows the switch; folding it in would make every
   row "Not showing" right after the merchant turns offers back on). A host with no categories gets `visible:false`,
   `reason:"host_no_category"` on every row, exactly like `/offers`.
3. **Reason codes:** UI codes `blocked`, `needs_ok`, `category_blocked`, `same_category`, `no_category`, plus `host_no_category`,
   `currency_mismatch`, `no_live_offer` (UI updated with copy for the first and last; the rest show "Not showing right now").
   Host rule reasons win over supply reasons, so a blocked brand always reads "Blocked".
4. **Which brands are listed:** approved, active brands with a live deal, plus brands that already have a rule for this host (so a
   blocked brand whose deals ended can still be unblocked). Never listed: the host's own brand, brands of uninstalled advertisers,
   pending/rejected brands, demo brands on real stores. `PUT /host/brands/:id` answers 404 for unlisted brands (no probing).
5. **`brandId` is a string** (UI type), the DB id as text. `PUT` returns `{brandId, rule, visible}` plus `reason` when hidden.
   `rule:null` deletes the rule (Unblock).
6. **Allow vs same category:** an `allow` rule does not override the competitor rule; same-category brands need
   `allowSameCategory` (SCOPE 7.1, and what the UI's local preview does).
7. **`PUT /host/settings`:** partial body, unknown keys 400 `invalid_field`, `maxOffers` 1 to 5, returns full `HostSettings`
   (no `shopGid`). `blockedCategories` replaces the whole list. Whenever `offersEnabled` is in the body the metafield is written
   (also when the value looks unchanged, review L7), in the order that keeps the safe side: turning **off** writes
   `{"enabled":false}` first (if that fails: 502 `metafield_failed`, nothing saved); turning **on** saves first, then writes
   `{"enabled": live}` (`false` while the shop has no category); if that write fails the whole patch is reverted and the answer is
   502, so the UI reverts its optimistic toggle. The banner can be hidden while offers are on, never shown while they are off.
8. **Onboarding:** `POST /onboarding/category` takes 1 to 3 known codes (400 `invalid_categories`), also used by Settings; the stored
   step only moves forward. Response `step` uses the same derivation as `/bootstrap` (1 no category, 2 category saved, 3 finished), so
   `POST /onboarding/complete` without a category returns `step:1` (lead decision: no category, no offers). The banner step is not
   stored: `/bootstrap.onboarding.blockSeen` comes from the preview ping.
9. **`/categories`:** `[{code,label}]` in taxonomy order, `Cache-Control: private, max-age=86400`.
10. **`/metrics`:** builder B's `getMetrics` unchanged (brand rows carry `label`). Update 1 serves `role=host` only;
    `role=advertiser` answers 403 `advertiser_not_enabled` until the advertiser role ships (U2). `bootstrap.summary30d` stays on
    builder A's single-RPC sum (same rate rules).
11. `selection.ts` `DEFAULT_SETTINGS.maxOffers` is 5, matching the `t_host_settings` default and the UI range.
12. The admin function imports `../api/lib/selection.ts` and `../api/lib/metrics.ts` directly (Supabase bundles relative imports);
    moving them to `_shared/` is optional.

13. **Banner is strictly opt-in (review H1).** The extension renders for buyers only when `$app:shoperks/config` is exactly
    `{"enabled":true}`; missing (every v1 install), unreadable or false means hidden. The admin writes `true` only while the shop
    is live (`fn_banner_state`: installed, category saved, offers on) and `false` otherwise: on `/bootstrap` when the stored sync
    state differs, was never written, predates a reinstall or is older than a day (`fn_banner_synced`, columns
    `t_shop_install.banner_synced/_at`), after `POST /onboarding/category`, and on every on/off change. In the checkout editor the
    banner always renders with a preview note (and still sends the preview ping), so merchants can place it before setup is done.
14. **`/offers` never returns a claim's code (review M5).** `claimed` carries `dealId`, `title`, `brand`, `validTill` only. This
    changes SCOPE 7.1 case 16 ("response includes claimed with the same code"): the pid is guessable (shop domain + order number).
    The code comes back only to the email that claimed it: `POST /claim` with the same email (same deal: `ok`; other deal:
    409 `already_claimed` with the code), or `POST /claim {pid, email, reveal:true}` (no consent, never creates a claim; 404
    `no_matching_claim` otherwise). Another email gets 409 `already_claimed` with `claimed.code = null`.
15. **Repeat buyer (review L4).** The same email already holding a deal from an earlier order gets 409 `already_have` with their
    code; the current order stays unclaimed (its one claim can be another brand).
    **Since migration 025:** only while that coupon still works. Used or refunded: 409 `already_used`; past its use-by date:
    409 `already_expired`; never the old code. The order can still take another offer. Test: `used_coupon.db.test.mjs`.
16. **Volume limits (review M5, re-review R1, R3, R4).** `/claim` 10 per pid per 10 min and 20 per IP per hour; reveal
    attempts (`reveal:true`, or `/claim` on an order that already has a claim) 5 per pid per day and 10 per IP per hour, every
    miss the same 404 `no_matching_claim`; `/ingest` 20 per pid per 10 min and 120 per IP per hour; `/px` 120 impressions per IP
    per hour (over it the icon still loads, nothing is recorded); per host per UTC day, claims at most impressions + 25
    (`fn_host_claim_cap_ok`). Over a limit: 429 `rate_limited`. Postgres fixed windows (`fn_rate_check`, unlogged `t_api_rate`).
    The IP comes only from `CF-Connecting-IP` (Cloudflare, in front of `*.supabase.co`), never `X-Forwarded-For`; a missing or
    malformed value means no per-IP key. IPs are salted and hashed (`IP_HASH_SALT`, else `JOBS_SECRET`). A failing limiter
    never blocks. Residual risk and the Update 2 fix: `docs/v2/ROLLOUT_U1.md`.
18. **Late uninstall (re-review R2).** An `app/uninstalled` receipt is ignored only when its triggered time is before the
    latest reinstall (`installed_at`) or more than 10 minutes before the last admin request (in-flight polls and clock skew
    never cancel a real uninstall).
17. **Other review fixes:** NULL category elements rejected (trigger + check constraints) and treated as "no category" by the
    selector (M1); orders without a currency use the shop currency in `/offers`, like `/host/brands` (M2); claims always get
    `host_shop_id` (trigger + backfill) and shop/redact also matches by order (M3); refresh rejected or GraphQL 401 falls back to
    one token exchange with the request's ID token (M4); customers/redact is scoped to the requesting shop and also matches
    `orders_to_redact` (L1); privacy copy says data requests are answered within 30 days (L2); `/px` and `/ingest` store nothing
    for domains that are not installed hosts or v1 brand stores (L3); late `app/uninstalled` (X-Shopify-Triggered-At before the
    latest reinstall or admin open) is ignored (L5); malformed %-escapes in admin paths are 404 (L6); no em dashes in
    `rewards.html` (L8); `supabase/config.toml` sets `verify_jwt = false` for api, gdpr, webhooks, admin, jobs (L10). Signature
    changes (L1, L5) were made in place in migration 008 (not deployed) so re-applying every migration stays a no-op; the rest is
    in migration 012.

## Built for Shopify follow-up (review L9)

The admin UI uses a small Polaris-look Preact kit (`admin-app/src/ui/kit.tsx`), not Polaris web components. That is accepted for
Update 1 (it does not block App Store review). Before applying for Built for Shopify, swap the kit for Polaris web components
(`polaris.js`, `s-*` elements) and re-check the bundle budget and `check.mjs` screens.

## Pending: needs a real store (dev store, not done here)

- App Bridge in the admin iframe: real ID tokens, `s-app-nav`, toasts with Undo, 401 re-auth retry.
- Real token exchange and refresh (`expiring=1`), `shop { plan { partnerDevelopment } }`.
- `metafieldsSet` on `$app:shoperks`/`config` with scopes `""` (WP0 spike 1), and the Thank You extension hiding the banner on the
  next load when `enabled=false`.
- The checkout editor preview really firing `/px?preview=1` (and before or after Save), `extension.editor` detection (the preview
  banner for a shop that is not live depends on it), editor deep link params.
- Strictly opt-in banner on a real store: no metafield = no banner on a real Thank You page; whether Shopify keeps the app-owned
  metafield across uninstall and reinstall. Full list: `docs/v2/ROLLOUT_U1.md` section 0 (H2).
- `orderConfirmation.order.id` equals the webhook order id (WP0 spike 2).
- `app/uninstalled` and `app/scopes_update` deliveries signed with the real secret.
- Lighthouse inside the admin (LCP, CLS, INP at p75), Chrome incognito; `frame-ancestors` accepted by Shopify's embedded checks;
  Polaris web components swap if required for Built for Shopify.
- pg_net job calls and Vault secrets (`jobs_secret`, `functions_base`) on Supabase; `get_advisors` on a Supabase branch.
- Staging (WP16, `docs/v2/STAGING.md` 6): real `shopify app deploy --config shoperks-dev` registering the shared extension on the dev app only; the staging `SUPABASE_URL` resolving to `staging` (first `/bootstrap` writes `{"enabled":false,"env":"staging"}`); zero banner requests to production.
- `https://www.shoperks.in/gift-icon.png` and the Vercel rewrite in the shoperks-website repo (deploy step, not done).
- Deno runtime of the edge function entry files (`index.ts`): logic is tested under Node and type-checked with `tsc --strict`; no Deno here.
