# Shoperks v2 Update 1: independent review

Reviewer: independent agent (did not write this code). Date: 2026-11-28.
Scope: `v2/baseline..v2/integration` (WP0 to WP7), against `docs/v2/SCOPE.md`, `docs/v2/ux/UX.md` and the builder notes.
Nothing was deployed or changed live. All DB work ran on a local Postgres on port 5439 (`/tmp/pg-review`).

## Verdict: SHIP AFTER FIXES

The code quality is high and the test suite is real (not stubbed). Auth, HMAC, token encryption, RLS, grants and
shop scoping of the admin API all held up under review. No critical security hole was found.
It is not ready to submit as is, for three reasons:

1. A host with no categories (every existing v1 install the moment the new `api` goes live, and any merchant who presses
   "Skip for now") keeps showing the Thank You banner, but the portal it links to is always empty (H1).
2. The platform facts that U1 rests on (WP0) were never checked on a real store. The merchant on/off switch, which is
   the main answer to requirement 5.6.2, has only been tested against fakes (H2).
3. Real (non-dev) stores see zero offers, because the only partner brands are demo brands, and those are now hidden on
   real stores. If App Review's store is not a partner development store, the reviewer sees an empty portal (H3).

Fix H1 to H3, then the medium items M1 to M4, and re-run the suite and the review tests.

## Verified test counts

I ran `scripts/test-all.sh` myself (2026-11-28 08:57Z, logs `/tmp/shoperks-test-all.4Ebr`). Exit code 0. Nothing was skipped or marked todo.

| Suite | Result |
|---|---|
| backend | PASS 93/93 |
| api | PASS 61/61 |
| extension | PASS 14/14 |
| ui | PASS 39/39 screens, typecheck ok, JS 19.5 KB gzip (budget 60 KB) |
| e2e | PASS 9/9 Playwright flows |

These match the numbers in `docs/v2/TESTING.md`.

Review tests: `docs/v2/review/tests/review_u1.db.test.mjs` (run:
`PGPORT=5439 PGDATABASE=shoperks_review node --test --test-concurrency=1 docs/v2/review/tests/review_u1.db.test.mjs`).
14 tests: 9 pass, 5 fail. Each of the 5 failures is a `BUG` test that checks for the safe behaviour, so a failure
confirms the bug:
- NULL brand category accepted, and the brand reaches buyers (M1)
- NULL host category accepted (M1)
- `/host/brands` and `/offers` disagree on currency (M2)
- `shop/redact` misses v1-path claims (M3)
- `customers/redact` is not scoped to the shop (L1)

The `RISK` tests pass. Each one documents an exposure that exists today.

## Findings (ranked)

| # | Sev | Where | Failure scenario | Suggested fix |
|---|---|---|---|---|
| H1 | High | `supabase/functions/api/lib/selection.ts:234`, `shopify-app/extensions/thank-you-perks/src/ThankYou.jsx:106`, `admin-app/src/screens/Onboarding.tsx:92` | `/offers` answers `host_no_category` for any host with no categories, but the banner only hides when the metafield says `enabled:false`, and a missing metafield means "on". This hits every existing install (the seed that mirrors prod has 2 `t_shop_install` rows, both with no categories) as soon as api v6 is deployed, before those merchants can even open the new embedded admin. It also hits every merchant who skips step 1 of onboarding. The buyer reads "Claim one exclusive offer", clicks, and gets "No offers available right now". A reviewer who skips the category step and places a test order sees a broken flow. Review test `RISK existing v1 installs...` shows this. | Gate the banner on readiness: have `/bootstrap` (first open) write `$app:shoperks/config = {"enabled":false}` (or add a `ready:false` key) until categories are saved, and flip it in `POST /onboarding/category`. Or remove "Skip" from the category step. Either way, add an e2e flow for "skip category, then banner hidden". |
| H2 | High | WP0 (no `docs/v2/SPIKES.md`), `docs/v2/TESTING.md` "Pending" | None of the 5 WP0 spikes were run. If `metafieldsSet` on `$app:shoperks` with scopes `""` fails, or `appMetafields` returns another namespace shape, `PUT /host/settings` returns 502 or the banner ignores the switch, and the 5.6.2 control silently does nothing. If `orderConfirmation.order.id` does not match, U2 attribution breaks. The editor deep link and the `extension.editor` preview ping only ever ran against fakes. | Run the WP0 spikes on the dev store with a dev copy of the app before submission. Record the evidence. Run one manual test: toggle off, then place a Bogus Gateway order (card `1`), and confirm the banner is gone. |
| H3 | High | `supabase/migrations/20261128000002_v2_categories_host_controls.sql:81`, `selection.ts:171` | The three prod brands are all `(Demo)`, and migration 002 flags them `is_demo`, so they only show on partner development stores. On any real store (and on App Review's store, if its plan is not `partnerDevelopment`) every order gets `no_eligible`, so the portal is empty. This is also CLAUDE.md blocker 5. | Seed at least one real, categorised, approved partner brand and deal before submitting. Confirm with Shopify which store type review uses. Say so in the review notes. |
| M1 | Medium | `supabase/migrations/20261128000002_v2_categories_host_controls.sql:41` (also `...011...sql:188,226`) | `c not in (select code ...)` is NULL for a NULL element, so the check passes. `array[null]` is accepted for brands and hosts. A brand stored with `{NULL}` is not "uncategorised" (length 1) and never intersects, so `/offers` serves it to every host, including direct competitors (review test: served to a skincare host). In U1 this needs a bad SQL write by Shoperks staff during moderation. In U2 advertisers set categories, which makes it a competitor-safety hole. A host with `{NULL}` sees same-category brands. | In `fn_check_categories`, reject `array_position(new.categories, null) is not null` and require every element `= any(select code ...)`. Add `check (array_position(categories, null) is null)` on both columns. Make `intersects()` / `brandRuleReason` treat any non-string element as uncategorised. |
| M2 | Medium | `supabase/migrations/20261128000011_v2_admin_host_controls.sql:125`, `selection.ts:178` | `/px` ingests orders without a currency. The portal only adds currency when an amount is present (`fn_api_ingest` only updates when `p_amount` is not null), so a 0-total order, or a buyer who strips URL params, never gets one. `/offers` then skips the currency rule, while `/host/brands` uses the shop currency. For a USD host with an INR deal, the dashboard says "Not showing (currency)" while buyers are offered the INR coupon (review test `BUG /host/brands and /offers disagree...`). This breaks the "dashboard never disagrees" promise, and shows coupons the buyer cannot use. | In `fn_offer_context`, fall back to `t_shop_install.currency` when the order currency is null. In `fn_api_ingest`, also fill currency when it is given without an amount. Add a test that compares both views when the order has no currency. |
| M3 | Medium | `supabase/migrations/20261128000008_v2_backend_rpc.sql:326` | `fn_shop_redact` only scrubs claims `where host_shop_id = v_id`. Claims made before U1, or during the rollout window through v1 `fn_allocate_coupon`, have a NULL `host_shop_id` and are never backfilled, so their buyer emails survive `shop/redact` (review test). The new privacy policy says "remove contact details of claims made from that store". | Also match on `order_public_id in (select public_id from t_order_ingest_log where store_identifier = v_domain)`. Backfill `t_coupon_allocation.host_shop_id` (and `t_event_log.host_shop_id`) from the ingest log in a migration. |
| M4 | Medium | `supabase/functions/_shared/tokens.ts:193`, `_shared/shopify.ts` (401 path) | When the stored refresh token is rejected by Shopify (revoked, or a reinstall where `app/uninstalled` was lost or late), `getAccessToken` throws and never falls back to token exchange, even though the request carries an ID token. GraphQL 401 is not retried either. Every metafield write then returns `502 metafield_failed` for up to 90 days, so the merchant cannot turn offers off: the 5.6.2 control is lost for that shop. | On `invalid_grant` from refresh, or a GraphQL 401, when `idToken` is present: delete the stored token and run the exchange once under the lease. Add a test. |
| M5 | Medium | `supabase/functions/api/lib/handlers.ts:31,185`, `...011...sql:128` | The pid is base64(`shopify:<order>:<shop>`) and `/ingest` is open, so anyone can make "orders" for an installed host and claim one coupon per fake order with throwaway emails. That drains `max_allocations` and inflates host claims (review test: 5 of 5 fake claims accepted). `/offers` returns `claimed.code` to anyone who can guess a pid (shop domain plus a sequential order number). Harmless while codes are shared (U1), but it leaks single-use codes once U2 adds unique codes. "One claim per order" is not enforceable without order proof (U2 `read_orders`). | U1: rate-limit `/ingest`, `/claim` and `/px` per IP and per shop. Cap claims per host per day relative to impressions. Only return `claimed.code` from `/offers` when the request also proves the claim (for example the claim email, or a claim token stored client-side in the portal tab's memory). U2: require webhook-verified host orders before issuing unique codes. |
| M6 | Medium | `supabase/migrations/20261128000003_v2_offers_codes.sql:87`, rollout | Once migration 003 is applied, the live v1 `api` gets a unique violation (HTTP 500, "isn't available") on any second claim for the same order (review test). Deploying api v6 before the migrations breaks `/offers` and `/ingest` (missing `fn_offer_context` / `fn_api_ingest`). The new portal before api v6 breaks ingest (v1 requires an amount). The app deploy before Vercel `/app` and `gift-icon.png` gives merchants a 404 admin and a broken icon. See the rollout order below. | Follow the rollout order below. Keep migrations, api v6 and the new portal within one short window. |
| L1 | Low | `...008...sql:265`, `supabase/functions/gdpr/handler.ts:49` | `customers/redact` from shop A also nulls contact data on claims made at shop B (no shop filter). It matches only on email: `orders_to_redact` is ignored, so a claim made with a different email on that order stays. | Scope by host shop (`host_shop_id` or ingest-log domain). Also redact allocations whose pid maps to `orders_to_redact`. |
| L2 | Low | `admin-app/src/screens/Privacy.tsx:33`, `portal-site/rewards-privacy.html:38`, `gdpr/handler.ts:56` | Both texts say data requests are answered "automatically". `customers/data_request` is only logged. The reviewer and the merchant are told something the code does not do. | Change the copy to "we answer within 30 days", or automate an export. |
| L3 | Low | `...010...sql:181`, `...010...sql:149` | Unauthenticated `GET /px?shop=X&preview=1` marks any shop's block as placed (onboarding step 2 turns green, health shows `waiting`). `/px` and `/ingest` write ingest rows for domains that never installed Shoperks: unbounded growth and impression spoofing (pre-existing in v1). | Accept preview pings only for installed shops (already the case for `block_seen_at`), and only persist ingest rows for installed shops. Rate-limit. |
| L4 | Low | `...006...sql:42-46` | Repeat buyer: on order 2, claiming a deal they already hold returns `ok` without recording order 2, so order 2 can then claim a second brand (review test). | On contact idempotency, still insert the allocation for this pid (`code` = existing code), or refuse with `already_have`. |
| L5 | Low | `...008...sql:122` | A late `app/uninstalled` (Shopify retries for up to 4 h) that is processed after a reinstall marks the shop uninstalled again and deletes the new token. Offers stop until the merchant opens the admin again. | Ignore uninstall receipts older than `installed_at`. Use `X-Shopify-Triggered-At` if present. |
| L6 | Low | `supabase/functions/admin/handler.ts:100,128` | `decodeURIComponent` on a malformed `%` sequence throws in `match()`, which runs before the try block: an uncaught exception and a runtime 500. | Wrap it, and return 404. |
| L7 | Low | `supabase/functions/admin/host.ts:122,128` | If the metafield write succeeds and `fn_host_settings_put` then fails, the banner and the DB drift. The next toggle compares against the DB and may skip the metafield write. | Write the metafield whenever `offersEnabled` is in the patch, or re-sync it on `/bootstrap`. |
| L8 | Low | `portal-site/rewards.html:6,48,102` | Buyer-facing copy still has 3 em dashes (U+2014). The admin SPA and the extension have none. | Replace with commas or hyphens. |
| L9 | Low | `admin-app/src/ui/kit.tsx` | WP3 acceptance says "Polaris components only". The UI is a Polaris-look Preact kit, not Polaris web components. This does not block App Store review, but it is a Built for Shopify risk. | Accept for U1 and track it for BFS, or swap to `polaris.js` web components. |
| L10 | Low | `supabase/` (no `config.toml`) | `admin`, `webhooks` and `jobs` need `--no-verify-jwt`. If someone forgets the flag once, every Shopify call gets a 401 from the gateway. | Add `supabase/config.toml` with `[functions.admin] verify_jwt = false` (and the same for the others). |

### Probes that came back clean
- Competitor rule: blocked brand, category-blocked brand (any overlap), multi-category brands, `allow` not overriding
  same-category or category blocks, manual approval, uncategorised brands, demo brands on real stores, the host's own
  brand by `shop_id` or `store_identifier`, and uninstalled advertisers are all excluded by one function
  (`brandRuleReason` + `evaluateDeal`) shared with `/host/brands`. The trigger rejects category codes with other case
  or whitespace (review test). Apart from M1 (NULL) and M2 (currency), I found no way for `/host/brands` to show a
  brand as hidden while `/offers` serves it.
- ID token: HS256 only, constant-time signature check, exp/nbf with 5 s leeway, aud, iss host = dest host, dest must
  be `*.myshopify.com`, fails closed without a secret. The shop comes only from the token. Every admin RPC takes
  `ctx.shopId`. `PUT /host/brands/:id` returns 404 for brands not listable for this shop, so there are no cross-shop
  reads or writes.
- Webhooks and gdpr: HMAC over the raw bytes, constant-time compare, fails closed. Dedupe on `X-Shopify-Webhook-Id`
  with a processing lease. A receipt that cannot be stored returns 500.
- Tokens: AES-256-GCM, random IV, AAD bound to shop id, `expiring=1`, single-flight lease. `/bootstrap` strips the token.
- DB: 19 tables created, 19 with RLS and no policies. Every SECURITY DEFINER function has a fixed `search_path`. v2
  functions are revoked from anon/authenticated (asserted under emulated Supabase default privileges).
  `fn_allocate_coupon` is hardened. Migrations are additive, and re-applying them is a no-op.
- Extension: zero capabilities, api_version `2026-10` (valid until about Oct 2027), renders nothing when
  `enabled:false`, order id `0` and the editor send a preview ping only, px sends shop+order only, no Shoperks branding.
  The appMetafields namespace format (`$app:...`) matches the 2026.10 type docs.
- Admin UI: no localStorage, sessionStorage or cookies (`credentials:'omit'`), 19.5 KB gzip, no em dashes, plain copy,
  error and loading states covered by `check.mjs`. App Bridge script after the api-key meta, CSP `frame-ancestors` set.

## Acceptance criteria without a real test

| WP | Criterion | Status |
|---|---|---|
| WP0 | All 5 spikes (metafield with scopes `""`, order id equality, editor deep link, optional scope request, App Events) | Not done, no `SPIKES.md` (H2) |
| WP1 | Applies on a copy of the prod schema; `get_advisors` clean | Only a hand-written v1 schema emulation (`supabase/tests/sql/01_v1_schema.sql`); no advisors run |
| WP3 | Loads inside admin, Chrome incognito, Lighthouse LCP/CLS in iframe, Polaris components only | Not tested (no store); Polaris not met (L9) |
| WP4 | Toggling off hides the banner on the next real Thank You load | Only unit-tested against an assumed `appMetafields` shape and a fake GraphQL |
| WP5 | Preview in the checkout editor sets `block_seen_at` | Unit-tested with an assumed `extension.editor` flag; e2e calls `/px?preview=1` directly |
| WP6 | Dashboard reads only `t_daily_metrics` | True by construction (`fn_admin_bootstrap`, `fn_metrics_rows`), not asserted |
| WP7 | shop/redact leaves no buyer contact of that store | Asserted only for claims with `host_shop_id`; fails for v1-path claims (M3) |
| All | Deno entry files (`*/index.ts`), Vercel rewrites and headers | Never executed (Node and the e2e server emulate them) |
| U1 | Banner hidden or useful when the host has no category | No test; the behaviour is wrong (H1) |

## Rollout order (recommended)

Precondition: v1 approved, Supabase on Pro, H1 to H3 and M1 to M4 fixed, WP0 verified on the dev store.

1. **Secrets** on Supabase: current `SHOPIFY_API_SECRET` (CLAUDE.md blocker 2), `SHOPIFY_API_KEY`, `TOKEN_ENC_KEY`,
   `JOBS_SECRET`, plus the Vault secret `jobs_secret` with the same value.
2. **Migrations 001 to 011** in one low-traffic window. Safe for the live v1 api and portal, except that a second
   claim on the same order now returns 500 (M6). Keep this window short.
3. **Edge functions `gdpr`, `webhooks`, `jobs`, `admin`** (`--no-verify-jwt`). Nothing calls `admin` yet. `gdpr` needs 008.
4. **Vercel (shoperks-website):** `gift-icon.png`, `/app` SPA, `/api/admin` rewrite, CSP headers, and the new
   privacy page text. Keep the old `rewards.html` for now.
5. **`shopify app deploy`** (embedded admin, new webhooks, extension with the readiness gate from H1). Re-check
   on the dev store that the block is still placed (CLAUDE.md lesson 2), the admin loads, and onboarding saves categories.
   With the H1 fix, banners stay hidden on hosts that have not finished setup.
6. **Edge function `api` v6**, then right after it **the new `rewards.html`** (the portal needs v6: ingest without an
   amount). The old portal and the old extension both work against v6, so this order cannot break buyers mid-way.
7. Smoke test on the dev store: test order, `/px` impression, portal, claim, `/offers` `claimed`, rollup, Home numbers,
   toggle off then a new order shows no banner.

Rollback: the migrations are additive. api v5 still runs on the v2 schema (apart from the one-claim index). Roll back
the extension by releasing the previous app version.

Without the H1 fix, do not deploy api v6 before every live host has categories: it empties their portals while the
banner stays visible.

## Fix status (2026-11-28, fixer)

Fixed in code on `v2/integration`: H1, M1, M2, M3, M4, M5 (codes no longer leaked; volume limits; the fabricated-order
residual is closed by Update 2's verified order webhooks), L1 to L8, L10. L9 accepted for Update 1 and tracked as a Built for
Shopify follow-up (`docs/v2/TESTING.md`). M6, H2 and H3 are not code: the deploy order, verifications and rollbacks are in
`docs/v2/ROLLOUT_U1.md`, with H2 and H3 listed there as pre-submission blockers. The review tests moved to
`supabase/functions/api/test/review_u1.db.test.mjs` (run by `scripts/test-all.sh`); all 14 pass. Details of each fix:
`docs/v2/TESTING.md`, contract decisions 7 and 13 to 17.

## Re-review (2026-11-28, independent reviewer)

Scope: fixer commits `5780306` to `76e47c5` on `v2/integration`. Same guardrails as before. The only production
access was one read-only `list_migrations` call on `uaokecumrzewyrtxzxov`.

### New verdict: SHIP AFTER THE TWO NON-CODE BLOCKERS (H2, H3)

The code fixes are real. Each one changes product code, not just a test. No new critical or high issue came from them.
What still stops submission:
- **H2** (WP0 checks on a real store). This now matters even more: with the strict opt-in rule, a wrong guess about
  the metafield shape would hide the banner everywhere. That fails safe, but the product would do nothing.
- **H3** (a real partner brand). Gating the banner does not cover "live shop, zero eligible offers". A real store
  with only demo brands still shows the banner and links to an empty portal.

Both are listed as blockers in `docs/v2/ROLLOUT_U1.md`. One medium residual is listed below (R1).

### Verified test counts (my own end-to-end run, 09:29Z, logs `/tmp/shoperks-test-all.msjB`, exit 0, 0 skipped)

| Suite | Before fixes | Now |
|---|---|---|
| backend | 93/93 | 111/111 |
| api | 61/61 | 101/101 (includes the 14 review tests, now in the suite) |
| extension | 14/14 | 19/19 |
| ui | 39/39 screens, 19.5 KB | 39/39 screens, 19.5 KB |
| e2e | 9/9 | 10/10 |

### Were the review tests weakened?

No. The 5 `BUG` tests (NULL brand category, NULL host category, currency disagreement, shop/redact v1 claims,
cross-shop customers/redact) are unchanged and now pass. The `RISK` tests rewritten as `FIXED` assert the opposite
of the old exposure, and assert it more strictly:
- the code is absent from `/offers`, `/claim` returns a null code to another email, and `reveal` with another email returns 404;
- the repeat buyer's allocation rows are checked exactly;
- zero ingest rows and zero orphan impressions for unknown domains.

Three tests stay `RISK` and still describe real exposures: fabricated orders, the `/px` preview spoof, and the v1
second-claim 500 during the rollout window. One gap: the fabricated-order test passes no IP hash, so it never
exercises the new limiter (see R1).

### Finding by finding

| # | Status | Evidence |
|---|---|---|
| H1 | Fixed | The extension is strictly opt-in (`configState` returns "on" only for `{"enabled":true}`; missing or unreadable means hidden). `fn_banner_state` defines live as installed, not redacted, has categories, and offers on. `/bootstrap` and `POST /onboarding/category` resync the metafield. Turning offers off writes the metafield first. Turning them on saves first, then writes, and reverts the save if the write fails. Both write orders fail toward hidden. The editor always renders a "Preview only" banner, and the icon still sends the preview ping. My trace found no path that shows the banner for a non-live shop, apart from the brief reinstall-after-redact window that `ROLLOUT_U1.md` already notes (the managed install opens the admin straight away, which rewrites the metafield to false). A live shop is hidden only when a metafield write failed, until the next admin open. That is safe. |
| H2, H3 | Open (not code) | Pre-submission blockers in `ROLLOUT_U1.md`. |
| M1 | Fixed | The trigger now uses `array_position(..., null)` plus `= any`, with a CHECK constraint on both tables. `hasValidCategories` runs before the overlap checks for brands and hosts. |
| M2 | Fixed | `fn_offer_context` falls back to the shop currency. `fn_api_ingest` stores a currency even when no amount is given. The review test passes. |
| M3 | Fixed | A trigger fills `host_shop_id` on every insert, including the v1 `fn_allocate_coupon` path. Old rows are backfilled. `fn_shop_redact` also matches by the store's orders, and does so before clearing the ingest payload. |
| M4 | Fixed | A rejected refresh token now falls back to token exchange, once, under the lease. A GraphQL 401 triggers one forced exchange and a retry. The dead token is deleted. Tests cover it. |
| M5 | Partly fixed | Code leak closed (see above). Volume limits added. Residual: see R1. |
| M6 | Documented | Deploy order in `ROLLOUT_U1.md`. It matches my recommendation. |
| L1 | Fixed | `customers/redact` is now limited to the requesting shop, and also matches `orders_to_redact` through their pids. |
| L2 | Fixed | Privacy copy no longer says data requests are answered automatically. |
| L3 | Fixed | `/px` and `/ingest` store nothing for unknown shops. The preview spoof is accepted as low risk. |
| L4 | Fixed | New `already_have` status: the earlier order's code comes back, and this order stays unclaimed. |
| L5 | Fixed, with a new low issue (R2) | Uninstall receipts dated before the shop's reinstall or last admin open are now ignored (see R2). |
| L6, L7, L8, L10 | Fixed | Malformed `%` escape now returns 404. Daily metafield resync heals drift. No em dashes left in `rewards.html` or the admin screens. `supabase/config.toml` sets `verify_jwt = false`. |
| L9 | Accepted | Tracked as a Built for Shopify follow-up. |

### Migration 008 edited in place

Safe. Production has only the three v1 migrations (`shoperks_core_schema`, `fn_allocate_coupon`,
`fn_allocate_coupon_search_path`), so nothing from v2 has been applied. The edits use `drop function if exists` on
the old signatures, and the grant list matches the new ones.

My own probe on port 5439 (`/tmp/review_reapply.mjs`): v1 schema and seed, then 001 to 012, then 001 to 012 again.
- The 47 function definitions and their ACLs come out identical (md5 of `pg_get_functiondef`).
- No `fn_*` function is executable by `anon`.
- Every table has RLS.

Caveat: re-running a single early file on its own (for example 002, 008 or 010 without 012) brings back the
pre-fix function bodies. Only re-apply the full ordered set.

### New residual findings

| # | Sev | Where | Scenario | Fix |
|---|---|---|---|---|
| R1 | Medium | `supabase/functions/api/lib/handlers.ts` `ipHashFrom` | The per-IP key uses the first `X-Forwarded-For` address. Proxies usually append the real IP after whatever the client sent, so an attacker who sends a different `X-Forwarded-For` on each request gets a fresh bucket each time. That makes the per-IP limits (20 claims, 120 ingests per hour) easy to bypass. The per-pid limits do not stop fabricated orders, because each fake order has its own pid. The limiter also fails open on DB errors (deliberate). Result: shared-code deals can still be drained with scripted claims until U2. Separately, Indian mobile carriers put many users behind shared IPs, so the per-IP caps may throttle real buyers at scale. | Key on `cf-connecting-ip` first (set by the edge and not client-controlled), or on the last hop the gateway appends. Verify on Supabase which header carries the real IP. Add a per-host daily claim cap tied to that host's impressions. |
| R2 | Low | `supabase/migrations/20261128000008_v2_backend_rpc.sql` `fn_shop_uninstalled` | A real uninstall is ignored if any admin request updated `last_opened_at` after the uninstall time (for example the 5 s onboarding `/bootstrap` poll in flight), or because of clock skew between Shopify and the DB. The shop then stays marked installed and keeps its token until shop/redact 48 h later. The extension is gone, so buyers are not affected. | Compare against `last_opened_at - interval '2 minutes'`, or ignore only when the shop was reinstalled after the uninstall time. |
| R3 | Low | `handleClaim` `reveal` | Without consent, anyone holding a pid can check whether a given email made that order's claim. This is rate-limited, but subject to R1. | Accept for U1, or answer 404 the same way for both cases and limit reveals per pid to a few. |
| R4 | Low | `fn_api_px` | `/px` has no volume limit, so impressions can still be inflated for installed hosts with fake order ids (the same issue as L3 for installed shops). | Apply the same per-IP limit as `/ingest`. |

The rollout order in `ROLLOUT_U1.md` is still valid. With H1 fixed, api v6 can ship right after the app deploy
without emptying portals: banners stay hidden until each shop is live.

## Re-review fix status (2026-11-28, fixer)

- R1: per-IP keys come only from `CF-Connecting-IP` (sources in `clientIp`, `api/lib/handlers.ts`), never `X-Forwarded-For`;
  a missing or malformed value means no per-IP key. New per-host daily claim cap (impressions + 25, `fn_host_claim_cap_ok`).
  A live check of the header is step 7 of `docs/v2/ROLLOUT_U1.md`.
- R2: ignored only if triggered before the reinstall, or more than 10 minutes before the last admin request.
- R3: reveal budget 5 per order per day and 10 per IP per hour, shared with `/claim` on an already-claimed order; every miss
  is the same 404 body.
- R4: `/px` 120 impressions per IP per hour (the icon always loads).
Tests: `review_fixes.db.test.mjs` (R1, R3, R4), `admin_banner.test.ts` (R2).
