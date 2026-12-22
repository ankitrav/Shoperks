# Shoperks v2 Update 1: rollout runbook

> **Superseded 2026-12-23 for the real release: use `docs/v2/ROLLOUT_PROD_U1U2.md`.** Kept for details and rollbacks.

Status: written 2026-11-28, after the review fixes (docs/v2/review/REVIEW_U1.md). **Nothing in this file has been run.**
Every step changes something live, so a person runs it, in this order, and checks each step before the next one.
Project ref `uaokecumrzewyrtxzxov`. Dev store `shoperks-dtpxf0et.myshopify.com` (visitor code `utwewm`).

## 0. Blockers before App Store submission (not fixable in code)

These must be done first. U1 should not be submitted while any of them is open.

| # | Blocker | What "done" means |
|---|---|---|
| H2 | **WP0 checks on a real store.** Every platform fact U1 relies on has only been tested against fakes. | On the dev store, with a dev copy of the app (not the live app), and with written evidence (screenshots or GraphQL output) saved in `docs/v2/SPIKES.md`: (1) `metafieldsSet` on `$app:shoperks` / `config` works with scopes `""`, and `shopify.appMetafields` in the Thank You extension returns it in the shape `ThankYou.jsx` reads (`target.type = shop`, `metafield.namespace/key/value`). (2) `orderConfirmation.order.id` equals the order id in the webhook payload (needed for U2 attribution and for the `orders_to_redact` match). (3) The checkout editor preview really loads the icon as `/api/px?shop=...&preview=1` (`extension.editor` set, or order id `0`), so the banner renders there marked "Preview only" even when the shop is not live. (4) The editor deep link opens the Thank You page with the block. (5) Manual test: offers **off**, place a Bogus Gateway order (card `1`), the banner is gone; offers **on**, new order, the banner is back. Also: a store that has never opened the new admin (no metafield) shows **no** banner. |
| H3 | **At least one real partner brand and deal.** The only brands in prod are the three `(Demo)` brands. Migration 002 flags them `is_demo`, so they show only on partner development stores. If App Review's store is not a development store, the reviewer sees an empty portal. | One real, approved, categorised brand with a live deal (valid for 60+ days, `https://` website, enough `max_allocations`) is in prod, and its category does not clash with the category the reviewer will pick. Ask Shopify which store type review uses and say in the review notes which category to pick. Also CLAUDE.md blocker 5. |
| P1 | Supabase on **Pro** (free tier pauses after a week idle: CLAUDE.md lesson 5). | Project plan shows Pro; point-in-time recovery on. |
| P2 | v1 approved, or v1 review withdrawn on purpose. Do not change prod while v1 is in review. | Partner Dashboard shows the state. |

Review notes for App Review must say: open the app first and pick a category (the banner stays hidden until then, by design), then add the app block to the Thank You page (CLAUDE.md lesson 2).

## 1. Before you start

1. Pick a low-traffic window of about one hour for steps 3 to 7 (the M6 window below is the only part that hurts buyers).
2. Back up what you may roll back to:
   - `supabase functions download api --project-ref uaokecumrzewyrtxzxov` (and `gdpr`) into a folder outside the repo. That is api **v5** and the v1 gdpr.
   - Note the current Vercel production deployment of shoperks-website (you will "promote" it to roll back).
   - `shopify app versions list` and note the current live version (`shoperks-rewards-3` or later).
   - On Pro: note the time, so point-in-time recovery can restore the DB to just before step 3.
3. Run `scripts/test-all.sh` on `v2/integration` locally. Everything must pass.

## 2. Secrets (Supabase)

Do:
- `supabase secrets set --project-ref uaokecumrzewyrtxzxov SHOPIFY_API_SECRET=<current client secret> SHOPIFY_API_KEY=<client id> TOKEN_ENC_KEY=<base64 32 bytes> JOBS_SECRET=<random> IP_HASH_SALT=<random>`
  (`SHOPIFY_API_SECRET`: check in the Partner Dashboard that it was not rotated; CLAUDE.md blocker 2. `IP_HASH_SALT` is optional; without it the api uses `JOBS_SECRET`.)
- Vault secret `jobs_secret` with the same value as `JOBS_SECRET` (SQL editor: `select vault.create_secret('<value>', 'jobs_secret');`).
- Vault secret `functions_base` (WP15: migration 007 no longer contains the project ref; jobs read the URL at run time and send nothing without it): `select vault.create_secret('https://uaokecumrzewyrtxzxov.supabase.co/functions/v1/', 'functions_base');`.
- Do NOT set `SHOPERKS_ENV` on production (unset or `prod`; `staging` there makes every banner metafield write fail with `misconfigured_env`).

Verify: `supabase secrets list` shows all five names. The live v1 gdpr still answers 401 to an unsigned POST and 200 to a correctly signed one (it uses `SHOPIFY_API_SECRET`).

Roll back: secrets are additive and unused until later steps. Only `SHOPIFY_API_SECRET` matters to v1; if v1 gdpr starts failing, set it back to the previous value.

## 3. Database migrations 001 to 012 (one window)

Do: apply `supabase/migrations/20261128000001_...sql` to `...000012_v2_review_fixes.sql`, in file order, in one session (`supabase db push`, or `apply_migration` one by one). There is no 009.

Known effect (review M6): from migration 003 on, the live v1 api (v5) returns HTTP 500 when the same order tries to claim a **second** deal (new one-claim-per-order index). The first claim of every order still works. Keep steps 3 to 7 short.

Verify after the last file:
- `list_migrations` shows all eleven; `get_advisors` (security and performance) shows nothing new above "info".
- `select count(*) from t_category` = 27; `select jobname from cron.job` includes `shoperks_purge_contacts`, `shoperks_metrics_rollup`, `shoperks_token_keepalive`, `shoperks_webhook_retry`.
- Every table in `public` and `app_private` has RLS on and no policies.
- v1 is unchanged for buyers: on the dev store place a Bogus Gateway order, open the v1 portal from the banner, claim one deal. It works, and the claim row has `host_shop_id` filled (trigger from 012).
- The three demo brands have `is_demo = true` and categories filled; no brand or shop has a NULL inside `categories`.

Roll back:
- Fast fix for the M6 symptom only: `drop index if exists uq_alloc_one_per_order;` (restores v1 claim behaviour; api v6 still keeps one claim per order in `fn_claim_offer`). Recreate it before step 7.
- Everything else is additive (new tables, columns, functions, a trigger on claims, two check constraints). api v5 and the v1 gdpr keep working on the v2 schema. A full revert means point-in-time recovery to the time noted in step 1; only do that if v1 buyers are broken.

## 4. Edge functions `gdpr`, `webhooks`, `jobs`, `admin`

Do: `supabase functions deploy gdpr webhooks jobs admin --project-ref uaokecumrzewyrtxzxov`. `supabase/config.toml` keeps `verify_jwt = false` for all of them (review L10), so no flag is needed. Do **not** deploy `api` yet.

Verify:
- `gdpr`, `webhooks`: unsigned POST answers 401; a POST signed with the client secret answers 200 (gdpr needs migration 008: `fn_customer_redact` with 4 arguments).
- `jobs`: POST without `x-jobs-secret` answers 401. Within 10 minutes `cron.job_run_details` shows `shoperks_webhook_retry` succeeding (pg_net reaches the function).
- `admin`: `GET /functions/v1/admin/bootstrap` without a token answers 401 `invalid_session`.

Roll back: redeploy the downloaded v1 `gdpr`. `webhooks`, `jobs` and `admin` are not called by anything live until step 6 (`jobs` only by cron: unschedule `shoperks_token_keepalive` and `shoperks_webhook_retry` with `cron.unschedule` if it misbehaves).

## 5. Vercel (shoperks-website repo)

Do (in the shoperks-website repo, from this repo's `portal-site/`): add `gift-icon.png`, the built SPA `portal-site/app/` as `public/app/`, the `vercel.json` rewrites and headers (`/api/admin/*` to the `admin` function, `/app/*` to the SPA, CSP `frame-ancestors`), and the new `rewards-privacy.html` text. **Keep the old `rewards.html`** for now. Deploy to production.

Verify:
- `curl -I https://www.shoperks.in/gift-icon.png` is 200 `image/png`.
- `https://www.shoperks.in/app/` is 200 `text/html` with `Content-Security-Policy: frame-ancestors https://*.myshopify.com https://admin.shopify.com;`.
- `https://www.shoperks.in/api/admin/bootstrap` answers 401 `invalid_session` (the rewrite reaches the function).
- The old `rewards.html` still loads and the v1 banner flow still works on the dev store.

Roll back: promote the previous production deployment in Vercel.

## 6. Shopify app deploy (embedded admin, webhooks, opt-in extension)

Do: `cd shopify-app && SHOPERKS_CONFIRM_PROD=shoperks-rewards npm run deploy:prod` (Node 22.8+, CLAUDE.md lesson 4; plain `npm run deploy` refuses since WP15). This releases the embedded admin URL, the `app/uninstalled` and `app/scopes_update` subscriptions and the Thank You extension with the strictly opt-in banner (review H1).

Expected effect: **every existing install stops showing the banner** (no `$app:shoperks/config` metafield yet). That is intended: until the merchant opens the new admin and saves a category, the portal would be empty (`host_no_category`). The first admin open writes `{"enabled":false}`; saving the first category writes `{"enabled":true}`.

Verify on the dev store:
1. Re-add the app block to the Thank You page (CLAUDE.md lesson 2). In the checkout editor the banner shows with "Preview only. Buyers do not see this banner until you finish setup ..." and onboarding step 2 turns green (preview ping).
2. Place a Bogus Gateway order before finishing setup: **no banner** on the Thank You page.
3. Open the app in the admin: onboarding loads, pick a category, Continue. Place an order: the banner shows, links to the **old** portal (api v5), claim works.
4. Settings: offers off, place an order, no banner. Offers on again, order, banner back.
5. Uninstall and reinstall the app on the dev store: the shop row comes back, and the first admin open rewrites the metafield.

Roll back: `shopify app release --version <previous version>` (from step 1). Note: the previous extension shows the banner when the metafield is missing. If api v6 is already live (step 7), roll back api to v5 at the same time, or hosts without a category get a banner that opens an empty portal.

## 7. api v6 and the new rewards.html (together)

Do, back to back:
1. `supabase functions deploy api --project-ref uaokecumrzewyrtxzxov` (v6).
2. Right after it, in shoperks-website, replace `public/rewards.html` with this repo's `portal-site/rewards.html` and deploy to production.

The old portal and the old extension both work against v6, and the new portal needs v6 (ingest without an amount, `/claim` with `reveal`), so this order cannot break buyers in between.

Verify:
- `GET /functions/v1/api/health` answers `{"v":6}`.
- Dev store order (shop with a category, offers on): the icon request logs one impression; the portal shows offers; claim works; reload the portal: "You already claimed your reward for this order. Enter the email you used ..."; the claim email reveals the code, another email does not.
- `/offers?pid=...` for a claimed order has `claimed` **without** `code`.
- A dev store with no category gets `host_no_category` from `/offers` (and no banner, step 6).
- **Client IP header (re-review R1).** The per-IP limits key only on `CF-Connecting-IP` (set by Cloudflare in front of
  `*.supabase.co`; see `clientIp` in `api/lib/handlers.ts` for the sources). Confirm it on the live project: from one machine,
  send 25 `POST /api/claim` with `{"pid":"x","email":"a@b.co","reveal":true}`, each with a different forged
  `X-Forwarded-For` and `CF-Connecting-IP`. Requests 11 and later must answer 429 (the forged headers did not give fresh
  buckets). If they do not, the header is not set by the platform: the api then has no per-IP key (safe fallback), and the
  per-pid limits and the per-host daily claim cap still apply.
- Logs show no 500s. 429 `rate_limited` answers should be rare; many from one IP hash means the limits are doing their job (or are too tight: see `RATE_LIMITS` in `api/lib/handlers.ts`).
- If `uq_alloc_one_per_order` was dropped in step 3, recreate it now: `create unique index if not exists uq_alloc_one_per_order on t_coupon_allocation (order_public_id) where order_public_id <> '';`.

Roll back: redeploy the downloaded api v5 and promote the previous Vercel deployment. api v5 runs on the v2 schema (apart from the M6 second-claim 500).

## 8. Smoke test and the first 24 hours

- Run the full dev store flow once more: order, impression, portal, claim, rollup (wait 10 minutes), Home numbers in the admin, offers off then a new order shows no banner.
- Next day: `t_daily_metrics` has rows for the dev store; `t_webhook_receipt` has no rows stuck in `failed`; `cron.job_run_details` has no failures; `t_api_rate` stays small (rows older than a day are dropped).

## Residual risks accepted for Update 1

- **Fabricated orders (review M5, re-review R1).** The pid is base64 of shop domain and order number, and `/ingest` is public,
  so anyone can create "orders" for an installed host and claim one coupon per fake order. U1 limits this in Postgres
  (`t_api_rate`, `fn_rate_check`, `fn_host_claim_cap_ok`): `/claim` 10 per pid per 10 minutes and 20 per IP per hour;
  `/ingest` 20 per pid per 10 minutes and 120 per IP per hour; `/px` 120 impressions per IP per hour (re-review R4); and
  per host per UTC day, claims may exceed that day's impressions by at most 25 (every real claim follows a banner view).
  The IP is taken only from `CF-Connecting-IP`, never from `X-Forwarded-For` (client-controlled first entry), and only as a
  salted hash. Someone with many real IPs can still inflate impressions and then claims, slowly. Codes are not leaked:
  `/offers` never returns a code, and a claimed code comes back only to the same email, with at most 5 reveal attempts per
  order per day and 10 per IP per hour; every miss gets the same 404 (re-review R3). **Update 2 closes this**: unique codes
  are issued only for orders confirmed by the signed `orders/create` webhook (`read_orders`), so a made-up order cannot get a
  code.
- **Shared IPs.** Indian mobile carriers put many buyers behind one address (CGNAT). 20 claims per IP per hour is far above a
  single shop's normal claim rate, but a viral moment on one carrier could hit it. Watch 429s after launch and raise
  `RATE_LIMITS` if real buyers are throttled.
- **Preview ping (review L3).** An unauthenticated `/px?shop=X&preview=1` can mark an installed shop's block as placed (onboarding step 2 turns green). It changes only that hint; no orders, impressions or offers. Orders and impressions are now stored only for installed hosts (or known v1 brand stores).
- **M6 window.** Between steps 3 and 7 a second claim on one order gets a 500 from api v5 (see step 3 for the quick fix).
- **Uninstall and the metafield.** The admin cannot write the metafield after an uninstall (the token is gone). An uninstalled app's extension is not rendered, and on reinstall the first admin open rewrites the metafield. If Shopify keeps the app-owned metafield across a reinstall, a shop that was live before shows the banner again right away, which is correct because its category and settings are kept (shop/redact 48 h after uninstall clears both; the next admin open writes `{"enabled":false}`). Check this during H2.
- `t_api_rate` is an unlogged table: a database crash resets the counters. Acceptable for volume limits.
