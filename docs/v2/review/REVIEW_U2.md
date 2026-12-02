# Shoperks v2 Update 2: independent review

Reviewer: independent agent (did not write this code). Date: 2026-12-02.
Scope: `3e8590a..f24104b` on `v2/integration` (WP8 to WP11, WP17 to WP21, integration and rollout docs), read against
`docs/v2/SCOPE_U2.md`, the `CHANGES_*` notes, `TARGETING.md`, `TESTING.md`, `ROLLOUT_U2.md`, `STAGING.md`,
`docs/v2/compliance/` and the U1 review. Nothing was deployed or changed live: no Shopify CLI, no Supabase project,
no Vercel, no email provider, no dev store. All DB work ran on a local Postgres (port 5490, `/tmp/pg-rev-u2`; e2e on
5491, `/tmp/pg-rev-u2-e2e`).

## Verdict: SHIP AFTER FIXES

The core of Update 2 holds up. I tried to get a unique code for a made-up or spoofed order, to get two codes for one
order with parallel requests, to have a code counted at the wrong store, to break the webhook state machine with
out-of-order and refund-first deliveries, and to make a boost, the price band or the learning term undo a competitor
hide. All of these failed, as they should. Webhook HMAC is checked on the raw bytes before the body is scrubbed.
`landing_site` is reduced to the 16-hex token before anything is stored. Every new table has RLS on and no policies.
No function can be executed by `anon` or `authenticated`. No GraphQL query reads a customer name, email, phone or
address. Consent version and hash are stored with each claim. Reminders need their own consent, there is at most one
per claim, and a host terms gate applies. Unsubscribe tokens cannot be forged. The test suite is real and green.

It is not ready to roll out as is:

1. **H1.** An approved advertiser can change its brand categories, website, name and logo, and its offer title,
   description and image, with no new review. Competitor safety depends on the categories the advertiser declares,
   so an apparel brand that relabels itself "footwear" is served on apparel stores at once. Nobody checks the change.
2. **H2.** Unique codes, redemption matching and the lift test all rest on platform facts that have only been tested
   against fakes. The main one: the order id in the Thank You page pid must equal the webhook order id (U2-1). The others
   are that `sp` survives the `/discount/` redirect into `landing_site` (U2-2, U2-3), and that the probe and auto-apply
   behave the same on a real Online Store. ROLLOUT_U2 R2 already gates this. It must be done before any advertiser goes live.

Fix H1 and pass H2 on staging. Then fix M1 to M6, or at least M1, M2 and M5, before the flags in ROLLOUT 11 are turned on.
After that, re-run `scripts/test-all.sh` and the review tests below.

## Verified test counts

I ran `PGPORT=5490 E2E_PGPORT=5491 CHECK_PORT=4290 E2E_PORT=4291 PGDIR=/tmp/pg-rev-u2 E2E_PGDIR=/tmp/pg-rev-u2-e2e
scripts/test-all.sh` myself (2026-12-02 17:47Z, logs `/tmp/shoperks-test-all.QeK7`). Exit code 0. Nothing was skipped,
cancelled or marked todo.

| Suite | Result |
|---|---|
| backend | PASS 226/226 |
| api | PASS 260/260 |
| extension | PASS 43/43 |
| ui | PASS 117/117 screens, typecheck ok, JS 32.1 KB gzip (budget 60 KB) |
| e2e | PASS 18/18 Playwright flows |

These match `docs/v2/TESTING.md`. `node scripts/consent-hash.mjs --check`: `ok: 5 texts, hashes current`.

Review tests: `docs/v2/review/tests/review_u2_attack.db.test.mjs`, run from `supabase/functions/api/test` with
`PGPORT=5490 PGDATABASE=shoperks_test node --test --test-concurrency=1 ../../../../docs/v2/review/tests/review_u2_attack.db.test.mjs`
(it needs the pg_cron database that `supabase/tests/run.sh` creates). 19 tests: 12 pass and 7 are `todo`. Each todo test
asserts the safe behaviour, so its failure confirms a finding. Not wired into `test-all.sh`, so the main suite stays green.

Passing (verified behaviour): no unique code without a host order; another installed shop cannot verify a host pid;
20 parallel claims on one order give one allocation and one assigned code; parallel claims of two unique deals on one
order give one claim; a code used at another store is not counted; refund before `orders/create` ends reversed;
`orders/paid` after `orders/cancelled` stays reversed; a single-use code on a second order is not counted twice; a serve
token on another brand's store is not attributed; no reminder row without consent and exactly one with it; reminder
consent without a version is refused; forged and other-secret unsubscribe tokens fail.

Todo (confirmed findings): H1 (x2), M3, L1, L2, L3, L4.

## Findings

| # | Sev | Where | Failure scenario | Suggested fix |
|---|---|---|---|---|
| H1 | High | `supabase/migrations/20261128000014_u2_advertiser_terms.sql:308-321` (`fn_advertiser_brand_put` update branch), `:420-432` (`fn_advertiser_offer_update` in-place fields) | Review happens only once, on the brand's first offer. After approval, `PUT /advertiser/brand` changes `categories`, `website`, `name`, `logo` and `tagline`, and `PATCH /advertiser/offers/:id` changes `title`, `description` and `image`. All of it goes live at once and `review_status` stays `approved`. (1) Competitor rule: an apparel brand approved as `fashion_apparel` switches to `footwear`. At every apparel host it leaves the same-category tier and gets an affinity boost (19: fashion_apparel to footwear = 3). Host category blocks for apparel no longer match it. (2) The "Shop" link in copy mode and the link-arm "Visit" go to `website`, which can be any https URL. It is not tied to the shop's own domain. (3) Offer copy shown on other merchants' portals is never checked. Review test: two `todo` tests in `review_u2_attack.db.test.mjs`. | Treat `categories`, `website` and `name` as review fields. On change, set `review_status = 'pending'` and pause the brand's live offers (or keep the old values live until staff approve). Offer title, description and image changes go to `pending_review`. Better still, limit `website` to the shop's own `primary_domain` or `myshopify` domain. Add a DB test for each. |
| H2 | High (gate) | `shopify-app/extensions/thank-you-perks/src/ThankYou.jsx:120-121`, `supabase/functions/_shared/orders.ts:97-118`, `_shared/link_probe.ts`, `ROLLOUT_U2.md` R2 | The pid is built from `orderConfirmation.order.id` (an `OrderIdentity` gid). Webhook `t_host_order.order_public_id` is built from the Order id. If the two numbers differ on a real store, no claim is ever verified. Every unique-code claim then ends in "We could not confirm this order yet" for every buyer. The JIT lookup fails the same way. The lift test also depends on `landing_site` keeping `sp` through `/discount/CODE?redirect=`. All of it has only been tested against fixtures. | Run STAGING 6.3 (U2-1 to U2-8) and record the evidence in `SPIKES.md` before step 11.1. Add one e2e assertion that uses a real recorded `orderConfirmation` id next to the matching recorded `orders/create` payload. |
| M1 | Medium | `ROLLOUT_U2.md` section 8 rollback, `supabase/migrations/20261128000015_u2_discount_cohorts.sql:113-220` (`fn_claim_offer`) | Rolling back from api v7 to v6 is described as always safe. Once 11.1 has run (unique offers live), v6 calls `fn_claim_offer` directly. That function hands out unique codes with no verified-order check, so review U1 M5 (fabricated orders) is open again. v6 also ignores link arms (link-arm serves become claimable and the lift data is corrupted) and records serves without `ref_token`. | Put the verified-order check (and the link-arm refusal) inside `fn_claim_offer` itself, so every caller is safe. In ROLLOUT 8, say that after 11.1 the api rollback must first pause every advertiser brand (`fn_advertiser_review(id, false)`). |
| M2 | Medium | `supabase/functions/api/lib/selection.ts:587` (`armFor` per offer, no per-order guard); `SCOPE_U2.md` 7.3 | The banner promises "Claim one exclusive offer from our partner brands" (`ThankYou.jsx:193`). The scope argues the promise holds because the lift arm is per offer. That is false when only one offer is eligible, which is common in an early network. Then about 5% of those orders get only a "Discover {brand}" card and nothing to claim. A reviewer or host who lands on one sees a broken promise. | Never put an order's last claimable offer in the link arm. Either assign `link` only when at least one other selected offer is a coupon, or skip the serve from the test (keep it `coupon`, not counted). Add selection tests for both. |
| M3 | Medium | `20261128000017_u2_claim_consent.sql:88-94`, `20261128000016_u2_attribution_lift.sql:139-142` (`fn_host_order_verified`) | "Verified" only means a `t_host_order` row exists. A cancelled or voided host order (or one already fully refunded) still unlocks a single-use code. Place and cancel is a cheap way to farm codes, and in Update 3 it would earn host rewards for cancelled orders. Review test: `todo` M3. | Require `cancelled_at is null` and `financial_status not in ('voided','refunded')` at claim time, in SQL and in the JIT path. Optionally cap order age (for example 30 days) for a first claim. |
| M4 | Medium | `supabase/migrations/20261128000012_v2_review_fixes.sql:330-375` (`fn_shop_redact`, not updated in U2) | `shop/redact` for an advertiser or host leaves the new U2 data behind: `t_shop_install.primary_domain` and `advertiser_enabled_at`, the brand's `discount_link_host`, `t_attributed_order`, `t_order_refund`, `t_reconcile_state`, `t_discount_cohort` and `t_issued_code` (codes and gids), and `t_legal_acceptance` (already an open item). Unassigned live codes of a redacted advertiser are never voided. | Extend `fn_shop_redact`: null `primary_domain` and `discount_link_host`; delete reconcile state and refunds; void unassigned codes and close cohorts; anonymise or delete `t_attributed_order` rows for that shop. Add it to the GDPR DB test. |
| M5 | Medium | `portal-site/rewards.html` (no referrer policy), `portal-site/vercel.json:17-60` (headers only for `/app`) | The portal URL holds `shop`, `order`, `amount` and `currency`. The pid itself is base64 of `shopify:<order>:<host domain>`. Outbound brand links use `rel="noopener"` only. Browsers that do not default to `strict-origin-when-cross-origin` (older Safari, some in-app webviews) send the full URL as Referer. The advertiser's Shopify order then shows the host's domain and order id as its referring site. That is a host-identity leak to the advertiser, outside every analytics guard. | Add `<meta name="referrer" content="no-referrer">` to `rewards.html` (as `unsubscribe.html` has), `rel="noopener noreferrer"` on brand links, and a `Referrer-Policy: no-referrer` header for `/rewards.html` in `vercel.json`. |
| M6 | Medium (review risk) | `docs/v2/compliance/REVIEW_NOTES_U2.md:60`, `LISTING_DIFF_U2.md:18`, admin "Advertiser Terms" / "My offers on other shops" | The 5.6.3 answer says "this version adds no new banner content". That is true for the banner, but U2 turns the app into an openly two-sided ad network: self-serve advertisers, "Advertiser Terms", reach on other shops and a lift report. A reviewer who reads the listing and screencast may now judge the Thank You offers as advertisements in a checkout extension, which v1 could still frame as the store's own reward. | Before submitting, re-word the merchant-facing copy away from "advertiser" (for example "Partner offers" and "Partner Terms"). Keep the screencast on the host experience. Have a fallback answer ready (merchant control, opt-in only, no Shoperks branding). Do not submit U2 while the U1 5.6.3 outcome is unknown (R6). |
| L1 | Low | `supabase/functions/_shared/unsub.ts:21` | The unsubscribe token's first part is the unsalted SHA-256 of the buyer's email, in a URL inside the email and in `List-Unsubscribe`. Mail scanners, logs or anyone the mail is forwarded to can confirm a guessed address offline, and link it to other systems that use plain SHA-256 of email. Review test: `todo` L1. | Use an opaque id (outbox id or a random suppression token stored server side) plus the HMAC. Or HMAC the hash with a separate key before putting it in the URL. |
| L2 | Low | `20261128000015_u2_discount_cohorts.sql:460` (`fn_code_import_finish`) | On any retried import job, a "must be unique / taken / already" error marks the code `available`. The code is assumed to come from our first attempt, but it could belong to a different discount on the advertiser's store. Collisions are very unlikely (40 random bits), but nothing checks. Review test: `todo` L2. | For those codes, call `DISCOUNT_BY_CODE` and mark them available only if they belong to this cohort's `shopify_discount_gid` (the recovery path already has the query). |
| L3 | Low | `20261128000016_u2_attribution_lift.sql:401-406` (`fn_lift_counts`); `api/lib/lift.ts:141-156` | `x` counts converting serves (distinct pid), but `S` and `Q` sum individual orders. With two orders on one token, `Q` = sum of order squares, not the square of per-serve revenue. The variance is then too small and the revenue interval too narrow (review test `todo` L3: 20000 instead of 40000). The report can also be read at any time and calls a "result" as soon as the interval excludes 0 (peeking), which inflates false positives at moderate n. | Aggregate per serve first (`sum(order_total)` per `serve_pid`), then S and Q. Show the result only at fixed checkpoints, or use a wider (sequential) interval. Say in the report copy that it updates continuously. |
| L4 | Low | `20261128000016_u2_attribution_lift.sql:180` (`fn_order_apply`) | `p_order.pid` is taken from the caller instead of being derived from `(p_shop_domain, id)`. Today every caller computes it correctly, but any future caller or bug that passes a host pid under another shop's domain verifies that host order. Review test: `todo` L4. | Compute the pid in SQL (same base64 formula), or reject a payload whose pid does not decode to `shopify:<id>:<p_shop_domain>`. |
| L5 | Low | `supabase/functions/api/lib/selection.ts:410-417`; `TARGETING.md` 7 | The consent-gated redemption term divides the advertiser's own redemptions by `claims90d`. Those claims are buyer actions on other merchants' Thank You pages. The advertiser's consent does not cover host-derived counts. This is the same class as L1 in `LEGAL_REVIEW.md`, which only names the U1 claim-rate term. | Add the redemption term's denominator to legal item L1 (or use the advertiser's own data only, for example redemptions per serve token click on its store). |
| L6 | Low | `supabase/migrations/20261128000020_u2_advertiser_analytics.sql:250-266` | The k=3 merge per host category is applied per query range and per `dealId`. An advertiser can difference adjacent ranges or single offers to read one store's numbers inside a category bucket. The store is still not named, so this is low. | Compute bucket membership over a fixed trailing window (for example 90 days), not the requested range. |
| L7 | Low | `20261128000014_u2_advertiser_terms.sql:186` (`fn_advertiser_state`, SECURITY DEFINER) | `search_path = app_private, public` without `pg_temp` last. Only `service_role` can execute it, so this is hygiene. | `set search_path = app_private, public, pg_temp`. |
| L8 | Low | `portal-site/rewards/index.html:6,48,102`, `portal-site/rewards/privacy.html:1` | Legacy v1 portal files still contain U+2014. They are not part of U2 and not in the ROLLOUT copy list, but they sit next to the live files. | Delete them from `portal-site/` or fix the copy so nobody copies them to Vercel by mistake. |
| L9 | Low | `supabase/migrations/20261128000013_u2_env_flags.sql:22-31`; `ROLLOUT_U2.md` section 4 | Affinity, price band, auto-apply and learning are seeded ON. The rollout relies on a manual SQL step to turn them off. If that step is skipped, all four go live with api v7 at step 8, with no per-feature verification. | Seed every U2 behaviour flag as `false` in the migration (only `ranking_performance_terms` true). Turn them on in ROLLOUT 11. |

No critical findings.

## Checked and found sound

- Unique codes: one Shopify discount per weekly cohort. `code_expires_at >= serve_until + 14 days` is a table CHECK.
  A buyer always gets `validity_days` to `validity_days + 7` days, and claims draw only from the cohort whose window
  contains now. Voiding re-checks `status = 'available'` after the claim's row lock, so a code is never both assigned
  and void (also covered by the existing 50-claim boundary test). Ending an offer voids unassigned codes and keeps
  claimed ones valid. The GraphQL client pre-waits on the cost bucket, retries THROTTLED and 429, and never blindly
  retries a non-idempotent mutation. Partial bulk results mark missing codes failed.
- Webhooks: HMAC on raw bytes (U1), scrub before `fn_webhook_receive`, an allowlist even if `include_fields` were
  dropped, and forward-only status. Refunds are kept per refund id, so the webhook and reconcile do not double count.
  Codes are matched only against codes the sending shop issued. Token attribution needs `brand.shop_id` = sending shop
  and the 30 day window.
- Targeting: hides run before any factor. The tier sorts before the score. Learning reads `fn_legal_active` on every
  request (no cache), so a revoke applies to the next `/offers`. Non-consenting brands get the constant 0.25. Nothing
  is fitted. `/host/brands` reuses `evaluateDeal` with the amount forced unknown.
- Lift: the arm is FNV-1a of `lift:<pid>:<deal>`. The stored arm wins, and the link arm is refused in TS and in SQL,
  including before `/offers` ran. Comparisons are withheld below the minimum sample.
- Advertiser analytics: brand chosen from the session shop, `dealId` filtered inside that brand, ownership checked
  in SQL for the lift. The error for someone else's offer is the same as for a missing one. No host id, domain or name
  in any advertiser grouping.
- Portal and email: the claim stores version plus SHA-256 from `t_legal_doc` (the lock file matches the portal
  words). The reminder box is separate and unticked. The trigger queues only when `reminder_consent`, unique on
  `(allocation_id, kind)`. Skip rules include the host terms grant. A real provider is refused without a postal
  address. One-click unsubscribe always answers the same 200 text. Auto-apply links are built only from the probed
  `primary_domain` and a fixed `/?sp=` redirect path, so they cannot become an open redirect. No email, name or code
  appears in Shoperks URLs. No U+2014 in any U2 user-facing copy (admin SPA, portal v2, unsubscribe, email template,
  compliance texts).
- Security: every new admin route sits behind `handleAdmin` session verification and uses `ctx.shopId`. All `public`
  tables have RLS on with no policies (queried on the test DB). No function in `public` or `app_private` is executable
  by `anon` or `authenticated`. Secrets are not logged (`logError` logs message only; email errors carry status codes
  only). Migrations re-apply cleanly (`migrations.test.ts`).
- Compliance: required scope `read_orders` only, with `write_discounts` optional, and `read_all_orders` is not
  requested (reconcile is capped at 48 h, JIT at the 60 day default). Every GraphQL query and `include_fields` list
  was checked: no customer name, email, phone or address is read, which matches `PCD_LEVEL1.md`.

## SCOPE_U2 acceptance criteria not actually asserted

1. U2-1 to U2-8 on real stores. Covered: pid order id equals webhook order id; `sp` in `landing_site` after the
   `/discount/` redirect; `landing_site` delivered on 2026-10; `customerJourneySummary` fallback; auto-apply applies at
   checkout; probe classifies a real Online Store and a headless store. All are only run against recorded fixtures (H2).
2. "Unassigned cohort codes are deleted on the dev store": only against the fake Admin API.
3. Resend idempotency (`rem:<id>`) actually preventing a second email; real header rendering of `List-Unsubscribe`.
   These are only tested with the mock sender.
4. Real Shopify cost throttling and partial bulk failures: only against recorded fixtures.
5. Not in the spec and not tested: cancelled host orders (M3), brand or offer edits after approval (H1),
   single-offer orders in the link arm (M2), several orders on one serve token in the lift statistics (L3),
   `shop/redact` of U2 data (M4), api v7 to v6 rollback after unique offers exist (M1).

Everything else in SCOPE_U2 3.3 to 3.6, 4.5 (cases 17 to 33), 5.1 to 5.3, 6.1, 7.3, 7.4 and 10 has a matching
assertion in the suite. I checked this by test name and by reading the key DB tests: `verified_claim`,
`cohort_concurrency`, `code_pool`, `order_webhooks`, `email_reminders`, `lift_learning`, `advertiser_metrics`,
`affinity`, `claim_v2`, `portal_v2`, `admin_advertiser`.

## Rollout notes (ROLLOUT_U2)

- The order is safe for live buyers. Migrations are additive while v6 is live. 015 and 019 replace functions that v6
  calls, but keep the shared-code behaviour. The portal v2 goes out before api v7 and reads both offer shapes, and the
  legal texts are inserted before v7, so v7 never sees an unknown consent version. Unique offers cannot exist until
  step 9 grants `write_discounts`.
- Step 4 builds `uq_serve_ref_token` on `t_offer_serve` without `concurrently`. This is a short write lock at today's
  volume and acceptable, but run it in the low-traffic window as planned.
- Step 4 flag reset is manual (L9). Verify it is done before step 8, or fix the seed.
- Step 8 rollback is not safe once 11.1 has run (M1). Until M1 is fixed, add to ROLLOUT 8: "after 11.1, pause every
  advertiser brand before redeploying v6".
- Step 9 rollback leaves `read_orders` granted and removes the order webhooks. Unique-code claims then depend only on
  the JIT lookup and reconcile. As written, pause unique offers first.
- 11.1 must not start until H1 is fixed, because the first approved advertiser can change its categories the same day.
- 11.3 (lift) must not start until M2 is fixed.
- Every flag rollback (11.2 to 11.5) is a single row update and was checked in code to take effect on the next
  request (no cache).

## Fix status (fixer, 2026-12-02, branch `v2/integration`)

The 19 review tests now live in the api suite as `supabase/functions/api/test/review_u2.db.test.mjs` (run by
`scripts/test-all.sh`); all pass, none is `todo`. The two H1 tests assert the chosen fix (a held revision) instead of
"review_status leaves approved". New tests: `review_u2_fixes.db.test.mjs`, `review_u2_fixes.test.mjs` (api),
`code_pool.test.ts` (L2 job step), `env_migration.test.ts` (L9), `admin_advertiser.test.ts` (H1 through the admin API).
Code: migration `20261128000022_u2_review_fixes.sql` plus the files named below.

| # | Status | Fix |
|---|---|---|
| H1 | Fixed | `t_brand_revision`: after approval, name, line, logo, website and category changes of a brand and title, description and image changes of a live or paused offer are held; the live row keeps the approved values until `fn_review_revision` (founder, SQL editor, same model as `fn_advertiser_review`; queue `fn_review_queue`). While a category change waits, competitor rules (blocked category, same category, tier) use the union of live and pending categories (`competitorCategories`, `fn_brand_competitor_categories`), in `/offers` and `/host/brands`. The website must be the shop's myshopify domain or its verified primary domain (with or without `www.`), checked in SQL (`fn_brand_website_ok`, error `website_not_own_domain`). New offers of an approved brand still go live (SCOPE_U2) and are post-moderated (`new_offer_copy`, `fn_review_offer`). Admin UI shows held changes. ROLLOUT_U2 11.1. |
| H2 | Gate (not code-fixable) | Hard gate in ROLLOUT_U2 R2/11.1 and STAGING 6.3: U2-1 to U2-8 must pass before any advertiser goes live. Fail-safe in code: a pid mismatch never verifies (pid derived in SQL, L4); the JIT lookup refuses an order older than 30 days or whose total does not match the portal amount in the same currency, and logs `host_order_mismatch` with a reason code only (`verify.ts`). The suggested e2e assertion with a recorded real `orderConfirmation` id needs U2-1 evidence first. |
| M1 | Fixed | `fn_claim_offer` (what api v6 calls) refuses unique codes unless `fn_host_order_state` = verified and refuses stored link serves; the old body is `fn_claim_offer_core`. ROLLOUT_U2 8 explains why a rollback is now safe and what to pause for clean data. |
| M2 | Fixed | `orderArms()` (`selection.ts`): a lone offer is never in the test; when every offer of an order is in the test, the best-ranked one is a coupon and stored `lift_excluded`. Inclusion never depends on a lift bucket (the FNV buckets of two deals of one pid turned out to be correlated, so "exclude when the others are links" would have biased the arms). Excluded serves count in neither arm (`fn_lift_counts`). |
| M3 | Fixed | `fn_host_order_state`: cancelled, voided, fully refunded or over 30 days -> no code (`order_cancelled`, api answers 409 `not_available`, final). A claim whose host order is cancelled later keeps its code (Advertiser Terms 2.3) and gets `t_coupon_allocation.host_order_cancelled_at` (trigger on `t_host_order`), for Update 3 host earnings. |
| M4 | Fixed | `fn_shop_redact`: offers end, unassigned codes void, Shopify code and discount ids dropped, cohorts closed, import jobs stopped, attributed orders and redemptions keep amounts but lose the order id, revisions deleted, refunds and reconcile state deleted, `primary_domain`, `advertiser_enabled_at` and `discount_link_host` cleared, legal acceptances kept as evidence with `accepted_by = '0'` and revoked. `fn_customer_redact`: the orders in `orders_to_redact` (decoded from the pids of that shop) lose host order and refunds, advertiser order ids, serve tokens and reminder provider ids. |
| M5 | Fixed | `<meta name="referrer" content="no-referrer">` on `rewards.html` and both privacy pages, `rel="noopener noreferrer"` on every outbound link, `Referrer-Policy: no-referrer` headers in `vercel.json`. |
| M6 | Not code | Mitigation written in ROLLOUT_U2 0.1 and blocker R8 (wording, merchant control, screencast, fallback review answer, no submission while the U1 5.6.3 outcome is unknown). Product behaviour unchanged. |
| L1 | Fixed | Unsubscribe token = AES-256-GCM of the hash with a random IV plus an HMAC over it (keys derived from `UNSUB_SECRET`). |
| L2 | Fixed | A "taken" code of a retried job stays `pending_import` (`owner_check:`) until the job looks it up (`codeDiscountNodeByCode`) and `fn_code_owner_set` makes it available only on the cohort's own discount. |
| L3 | Fixed | Revenue summed per serve before squaring; differences use a 99% interval and the report says it updates continuously. |
| L4 | Fixed | `fn_order_apply` derives the pid from (sending shop, order id) (`fn_public_id`); a different payload pid is reported as `pidMismatch` and ignored. |
| L5 | Docs | Added to LEGAL_REVIEW L1 (b) and TARGETING 7; ROLLOUT_U2 11.4 waits for it. |
| L6 | Partly | A host-category bucket needs 3 stores over a fixed trailing 90-day window of all the brand's offers AND 3 in the asked rows. Differencing adjacent ranges can still narrow a bucket in principle; no row ever names a store. |
| L7 | Fixed | `fn_advertiser_state` search_path ends with `pg_temp`. |
| L8 | Fixed | Legacy `portal-site/rewards/` files deleted; a test scans every portal page for U+2014. |
| L9 | Fixed | 013 seeds every U2 behaviour flag off (013 was never applied anywhere); the manual flag step is gone from ROLLOUT_U2 4; e2e turns the flags on as after step 11. |

## Re-review (independent reviewer, 2026-12-03, `5e3d902..d49bdc2`)

Same guardrails and ports as the first review. Nothing was deployed or changed live.

### Verdict: SHIP (gated)

All of H1, M1 to M5, L1 to L4 and L7 to L9 are fixed in code, and each fix has a test. The tests were not weakened.
The 7 former `todo` tests now pass on the real behaviour. The two adapted H1 tests assert a design that does close H1
(see below). No critical, high or medium code item is left open. Two things still gate the release, as before:
**H2**, the platform facts U2-1 to U2-8 on staging (ROLLOUT R2, now a hard gate), and **M6/R8**, positioning before
submission. Neither can be checked in code.

### Verified test counts

`PGPORT=5490 E2E_PGPORT=5491 CHECK_PORT=4290 E2E_PORT=4291 scripts/test-all.sh`, 2026-12-02 18:37Z, logs
`/tmp/shoperks-test-all.q56F`, exit 0. Nothing was skipped, cancelled or marked todo.

| Suite | Result |
|---|---|
| backend | PASS 227/227 |
| api | PASS 307/307 (includes the 19 reviewer tests, now `review_u2.db.test.mjs`) |
| extension | PASS 43/43 |
| ui | PASS 117/117 screens, typecheck ok, JS 32.4 KB gzip |
| e2e | PASS 18/18 flows |

These match TESTING.md. After the run I queried the test DB. No function in `public` or `app_private` can be executed by
`anon` or `authenticated`, every `public` table has RLS on, and `service_role` holds execute on the new
`fn_record_serves_v2(..., boolean[])`.

### Finding by finding

- **H1: closed.** I checked `022:288-500` and `selection.ts` (`competitorCategories`, `brandRuleReason`, `evaluateDeal`
  tier, `hostBrandList`).
  - After approval, name, tagline, logo, website and category changes are held in `t_brand_revision`, and the live row
    keeps the approved values. The same applies to title, description and image changes of live or paused offers.
    A version-replace carries the pending copy over and does not apply it.
  - Union rule: while a category change waits, the blocked-category, same-category and tier checks use live plus
    pending categories. A pending change can therefore only hide the brand more. Affinity (a boost) still reads only the
    live categories, so a pending category cannot add a boost either. `/offers` and `/host/brands` share the code path.
    When the founder approves a category change, the new categories become live by human decision. That is the intended
    control, and ROLLOUT 11.1 tells the founder what to check.
  - Website: `fn_brand_website_ok` accepts only https on the shop's myshopify domain or its Shopify primary domain (with
    or without `www.`). It applies to new brands and to every change. No credentials or port are allowed.
  - New offers from approved brands still go live before review. They cannot dodge competitor rules, because those rules
    are brand-level and an offer carries no categories. Residual R1 (low): an advertiser can avoid the pre-moderation
    of an offer edit by ending the offer and publishing a new one, whose copy is live until `fn_review_offer`. That only
    affects copy (the portal does not render offer images), and the brand identity stays held. Fine for launch, as long as
    the founder works `fn_review_queue()` daily, as ROLLOUT says.
- **H2: fails safe.** The pid is now derived in SQL from (sending shop, id) (L4), so a webhook can only verify the pid
  built from its own order id. If the Thank You id differs from the webhook id, no host order ever matches and no code is
  issued. The test "a Thank You id that is not the webhook id never verifies" covers this. A JIT hit must also match the
  pid, be at most 30 days old and, when the portal sent an amount in the same currency, match the total. The amount comes
  from the URL and can be left out, so it only guards against honest mismatches. It is not a security control, and the
  pid equality is what matters. Refusals log `host_order_mismatch` with a reason code only. It remains a hard gate.
- **M1: closed.** `fn_claim_offer` (which v6 calls) now wraps `fn_claim_offer_core`. It refuses unique codes unless
  `fn_host_order_state = 'verified'`, and it refuses stored link serves. ROLLOUT 8 rollback is correct.
- **M2: closed.** In `orderArms`, a lone offer is never in the test. If every offer is in the test, the best-ranked one is
  a coupon stored as `lift_excluded`. Exclusion does not depend on buckets, so the included arms stay randomised.
  `fn_lift_counts` drops excluded serves from both arms. Residual R2 (low): a re-visit whose only remaining offer has a
  stored `link` arm (the coupon offer sold out in between) has nothing to claim. This is rare and acceptable.
- **M3: closed.** `fn_host_order_state` treats cancelled, voided, fully refunded or over 30 days as final
  (`not_available`). This is checked in SQL, in the gate and in the v6 path. Later cancellations are marked by a trigger
  and the claim keeps its code.
- **M4: closed.** `fn_shop_redact` and `fn_customer_redact` now cover the U2 tables. Order ids are replaced by `-id`,
  which keeps the unique keys intact. Legal acceptances are kept as evidence, revoked and with no staff id. That point
  is for the lawyer, as noted.
- **M5: closed.** `no-referrer` meta on all portal pages, `noopener noreferrer` on every outbound link, and headers in
  `vercel.json` for both the `.html` and the clean paths.
- **M6: documented.** ROLLOUT 0.1 and R8 cover wording, merchant control, the screencast, a fallback answer and "not
  while the U1 5.6.3 outcome is unknown". This is adequate, but I could not verify the wording in the listing or admin.
  R8 must be checked at submission.
- **L1 to L4, L7, L8: closed.**
  - L1: the token is AES-GCM with a random IV plus an HMAC that is checked before decrypting.
  - L2: an owner check through `codeDiscountNodeByCode` runs before a "taken" code becomes available.
  - L3: revenue is summed per serve, and the report uses a 99% interval and says it updates continuously.
  - L4: the pid is derived in SQL.
  - L7: `pg_temp` is last.
  - L8: the legacy files are gone, and a test scans for U+2014.
- **L5:** documented as a legal item, and 11.4 waits for it.
- **L6: partly fixed, residual accepted (low).** Buckets now need 3 stores over a fixed trailing 90-day window and 3 in
  the requested rows, so changing the range or offer no longer changes which buckets exist. Differencing adjacent ranges
  can still give one day's total for a bucket, which may come from a single (unnamed) store. Attaching that number to a
  store needs outside knowledge. `groupBy=day` for a network with one active host already reveals as much, and no
  identifier is ever returned. Revisit with noise or a minimum-change rule once the network has real volume.
- **L9: fixed in code, doc gap.** 013 now seeds every U2 flag off. But ROLLOUT 3 says "013 is already there from the U1
  setup" on staging, and 013 uses `on conflict do nothing`. A staging project set up before `d6abefe` therefore still has
  the flags ON. See R3.

### New or residual items (all low, none blocking)

| # | Where | Issue | Suggested fix |
|---|---|---|---|
| R1 | `022` offer create vs update | An offer edit can skip pre-moderation by ending the offer and publishing a new one (copy only). | Keep `fn_review_queue()` daily. Later, hold new-offer copy for brands that recently had a revision rejected. |
| R2 | `selection.ts` `orderArms` | A stored link arm can leave a re-visit with no claimable offer when the other offer has gone. | Treat a stored link as a coupon for display when no other claimable offer remains (not counted in the lift), or accept. |
| R3 | `STAGING.md:68`, `ROLLOUT_U2.md:57` | STAGING still lists 014 to 021 (not 022). An already-built staging project keeps 013's old ON flags. | Update the range to 022. Add "check `select key, enabled from t_feature_flag` = only `ranking_performance_terms` on" to the staging step. |
| R4 | `022:229` | `drop function fn_record_serves_v2(4 args)`. Applied after api v7 is live, PostgREST may answer schema-cache errors on `/offers` until it reloads (CLAUDE.md lesson 5). The planned order (022 in step 4, before v7) avoids it. | Keep 022 in step 4. Never apply it on its own under a live v7 without `notify pgrst, 'reload schema'`. |
| R5 | `fn_advertiser_brand_put` | A legacy approved brand whose website is off-domain gets `website_not_own_domain` if a client re-sends the unchanged website. | Skip the check when the value equals the live website, or have the SPA send only changed fields (it appears to; verify on staging). |

### Remaining gates before an advertiser goes live

1. R2 / H2: U2-1 to U2-8 pass on staging, with the raw ids side by side, and no `host_order_mismatch` lines.
2. R8 / M6: the positioning checklist is done, and the U1 5.6.3 outcome is known before U2 is submitted.
3. Founder review routine (`fn_review_queue()`) in place before 11.1.

### Re-review items: fix status (fixer, 2026-12-03)

| # | Status | Fix |
|---|---|---|
| R1 | Fixed | `fn_advertiser_offer_create` (022): a new offer of an approved brand is live only when its title, description and image equal copy already reviewed for that brand (`copy_reviewed_at`); otherwise `pending_review` until `fn_review_offer(id, true)` (which now also puts it live) or `fn_advertiser_review`. `fn_advertiser_offer_action` resume goes live only with reviewed copy. Tests: `review_u2_fixes.db` "R1", `admin_advertiser.test.ts`, `u2_integration.test.ts`. |
| R2 | Fixed | `selectOffers`: when only stored link serves are left, the best-ranked becomes a claimable coupon, released in SQL (`fn_serve_release_link`: arm coupon, `lift_excluded`), counted in neither arm; `/claim` releases it the same way. Tests: "R2" (DB) and the pure arm tests. |
| R3 | Fixed | STAGING 3 lists 014 to 022 and sets every U2 flag off explicitly with a check; ROLLOUT 1 and 4 say the same. |
| R4 | Fixed | 022 keeps the 4-argument `fn_record_serves_v2` (wrapper) and the 5-argument one has no default, so nothing a running api calls is dropped. ROLLOUT 4 states 022 goes in step 4, before api v7. A frozen copy of the v6 handlers (`api/test/fixtures/api_v6/`) runs ingest, offers, claim and reveal on the final schema, and gets no unique code for an unverified order. |
| R5 | Fixed | `fn_advertiser_brand_put` checks the website only when it changes (not equal to the live or pending value); a changed off-domain address still gets `website_not_own_domain` with the "Use your own store address" message. Test "R5". |
