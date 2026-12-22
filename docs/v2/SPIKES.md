# Staging spikes and checks (WP16)

Evidence for `docs/v2/STAGING.md` section 6. Each item: PASS / FAIL / NEEDS BROWSER, with the query and a result summary.
No secret, token or buyer data is recorded here.

## Run 1: database side, 2026-12-03 (agent, SQL only)

Target: staging project `xkzvpkompvtdgudtxmls` only (every call). Production (`uaokecumrzewyrtxzxov`) not touched.
State at start: migrations 001 to 022 recorded in `supabase_migrations.schema_migrations`; flags: only
`ranking_performance_terms` on; 0 brands, 0 deals; 2 installs; Vault `functions_base` names the staging ref.

### Seed loaded: `supabase/staging/seed_u1.sql`

Guarded (refuses unless Vault `functions_base` names `xkzvpkompvtdgudtxmls`, no Vault secret names the production ref,
the reviewer store is absent and `shoperks-staging.myshopify.com` is installed) and re-runnable (run twice: still 4
brands, 4 deals). Legacy shared-code brands (`shop_id` null), `is_demo = false` (staging stores are dev stores, where demo
brands show anyway, so `true` would test nothing), deals live from yesterday, `valid_till` +45 days, `end_time` +60 days,
cap 50, no minimum, currency null.

| Brand (id) | Categories | Deal (id) / code | Expected on Clothing host |
|---|---|---|---|
| Stride Shoes (Staging) (1) | footwear | 1 / STGSHOES15 | shown, tier 0 |
| Brew Lab (Staging) (2) | beverages | 2 / STGBREW20 | shown, tier 0 |
| Thread Co (Staging) (3) | fashion_apparel | 3 / STGTHREAD10 | hidden (same category); shown LAST with allow same category |
| Plain Goods (Staging) (4) | none | 4 / STGNOCAT10 | always hidden (uncategorised, SCOPE 7.1) |

The same file also inserts the two buyer consent texts (`buyer_claim_consent`, `buyer_reminder_consent`, version
2026-12-01, copied verbatim from `docs/v2/compliance/t_legal_doc.sql`, `on conflict do nothing`). See finding F1.

### Findings

- **F1 (blocker for the claim check, fixed on staging by the seed).** `t_legal_doc` was empty. The deployed api claims
  through `fn_claim_offer_v2`, which answers `consent_version_unknown` (HTTP 400) unless the portal's consent version
  (`rewards.html` sends `2026-12-01`) is in `t_legal_doc`. So every claim on staging would have failed. ROLLOUT_U2
  section 1 runs `t_legal_doc.sql` on staging only in the U2 rehearsal, but the U1 checks already need the two buyer
  rows. Production impact: api v7 must not go live before `t_legal_doc.sql` (ROLLOUT_U2 section 5 already orders this;
  worth a line in ROLLOUT_U1 / STAGING_RUNBOOK too). The host and advertiser terms rows were NOT inserted (not needed
  for U1; they turn on the "Updated terms" card).
- **F2 (known, fix pending deploy).** Banner image broken: px redirected to `www.shoperks.in/gift-icon.png` (404).
  Fixed in commit 2b6b464 (PORTAL_BASE), api redeploy pending. The seed uses
  `https://shoperks-staging.vercel.app/gift-icon.png` as the brand logo; if that file is not on the staging Vercel
  output, logos in the portal will also 404 (STAGING.md 4.4 says `gift-icon.png` is copied only if present).
- No webhook has arrived yet (`t_webhook_receipt` empty, `t_gdpr_request` empty): expected with scopes `""` and no
  uninstall so far.

### 6.1 WP0 real-store checks (store A, scopes "")

| # | Check | Result | Evidence |
|---|---|---|---|
| 1 | `metafieldsSet` on `$app:shoperks/config` works with scopes `""` and the extension reads it | PASS | `t_shop_install` id 1: `granted_scopes = ''`, `banner_synced = true` at 10:59:58 (`fn_banner_synced` runs only after `setConfigMetafield` succeeds, `admin/host.ts` `writeBanner`). The real order's impression (`t_event_log` id 1, 11:04:58) reached STG, which the banner only does after reading `{"enabled":true,"env":"staging"}` (also evidence for U2-8). |
| 2 | `orderConfirmation.order.id` equals the webhook order id | NEEDS U2 PROFILE | Portal link `order=6765812646043` recorded (`t_order_ingest_log.order_identifier`). No `orders/create` webhook with scopes `""`; run as U2-1. |
| 3 | Editor preview pings `/px?...&preview=1` (metafield present) | PASS (half) | `block_seen_at = 11:01:28`, before the first order (11:04:58), set only by the preview ping (`fn_api_px` with no order, migration 012). The no-metafield half (plain icon, no ping): NEEDS BROWSER. |
| 4 | Editor deep link opens Thank You with the block | NEEDS BROWSER | Lead placed the block and the admin showed "We can see your banner" (consistent with item 3). |
| 5 | Offers off: no banner; on: banner back | NEEDS BROWSER | Selection with `offersEnabled=false` returns `host_disabled` (below). The banner side needs two Bogus orders. |
| 6 | Store that never opened the admin shows no banner | NEEDS BROWSER | Store B already opened the admin (`banner_synced = false`, so its metafield is `{"enabled":false,...}`); a true no-metafield case needs a fresh dev store or a reinstall before the first admin open. |
| + | pg_net jobs succeed | PASS | `cron.job_run_details`: code_pool_refill, metrics_rollup, reconcile_orders, webhook_retry all `succeeded`; `net._http_response`: 10 x HTTP 200, 0 errors. |
| + | Token stored encrypted | PASS | `app_private.shop_token` for shops 1 and 3: `access_token_enc` 66 bytes (12 nonce + 38 + 16 tag), does not start with `shp`; expiring offline token (access ~1 h, refresh 90 days). Values not read. |
| + | `is_dev_store` from Shopify | PASS | Both installs `is_dev_store = true`, `shop_gid` set, currency USD, tz America/New_York. |
| + | `app/uninstalled`, `app/scopes_update` signed and processed; uninstall/reinstall; ID token, toasts, 401, incognito, Lighthouse, frame-ancestors, CF-Connecting-IP | NEEDS BROWSER | Nothing in `t_webhook_receipt` yet. |

### 6.2 U1 regression

| Check | Result | Evidence |
|---|---|---|
| Onboarding state of store A | PASS | categories `{fashion_apparel}` (Clothing), `onboarding_step = 3`, `t_host_settings`: offers on, same category off, approval auto, max 5; `fn_banner_state` live. |
| Real order ingest and events (order 6765812646043) | PASS | `t_order_ingest_log` id 1, pid `c2hvcGlmeTo2NzY1ODEyNjQ2MDQzOnNob3BlcmtzLXN0YWdpbmcubXlzaG9waWZ5LmNvbQ` (base64url of `shopify:6765812646043:shoperks-staging.myshopify.com`), amount 630 USD, store type shopify. `t_event_log`: impression 11:04:58, portal_view 11:05:16.919, click 11:05:16.955, all `host_shop_id = 1`. No serves yet (portal ran before the seed). |
| Selection for that order (what `/offers` will return) | PASS | `select fn_offer_context('<pid>')` (the exact context the api loads), fed to the real `supabase/functions/api/lib/selection.ts` `selectOffers` under Node 22. Default: **Stride Shoes, Brew Lab** (both tier 0, scores 0.03688 / 0.03675, rotation only); excluded: 3 `same_category`, 4 `uncategorised`. With `allowSameCategory = true`: Stride, Brew Lab, **Thread Co last** (tier 1, although its score 0.03679 beats Brew Lab). Block brand 1: Brew Lab only. Block category beverages: Stride only. Offers off: `host_disabled`. Another pid: same two, same order here (rotation can flip close scores across pids). |
| Portal lists offers, claim, reload "already claimed", reveal by email | NEEDS BROWSER | Data ready (F1 fixed). |
| `/offers?pid=` of a claimed order has `claimed` without `code` | NEEDS BROWSER (then SQL) | `fn_offer_context` builds `claimed` with no code field (migration 022). |
| Block brand / category / allow same category: `/offers` and admin agree | NEEDS BROWSER | Expected results in the selection row above. |
| Rollup after 10 minutes | PARTIAL | `shoperks_metrics_rollup` runs every 10 min (succeeded); `t_daily_metrics` has 1 row. Compare with Home after orders. |
| Env key and network requests only to STG / shoperks-staging.vercel.app | PARTIAL | The impression landed on STG (item 1). Devtools check: NEEDS BROWSER. |

### Advisors (staging)

- Security: 42 x INFO "RLS enabled, no policy" (intended: deny by default, access only through the service role and
  functions). 2 x WARN mutable `search_path`: `public.fn_order_status`, `public.fn_status_forward` (migrations 016/022);
  low risk, add `set search_path = public` in a later migration.
- Performance: WARN duplicate index on `t_email_outbox` (`idx_outbox_sent` from 020 equals `idx_outbox_sent_day` from
  018; drop one later). INFO: 19 unindexed foreign keys, 17 unused indexes (empty database), Auth connection setting.
  Nothing serious.

### Still to click in the browser (founder or lead)

1. After the api redeploy with 2b6b464: check the banner image loads on a new Thank You page.
2. Reload `https://shoperks-staging.vercel.app/rewards.html` for order 6765812646043 (the "View my rewards" link of that
   order): expect exactly **Stride Shoes (Staging)** then **Brew Lab (Staging)**; no Thread Co, no Plain Goods.
3. Claim Stride Shoes with your own allowlisted email: code `STGSHOES15` shown. Reload: "already claimed"; the reveal
   with the same email shows the code, another email does not.
4. Admin on store A, Settings: allow same-category brands. Reload the portal for a NEW order (the claimed order shows
   the claim): Thread Co (Staging) appears last. Then turn it off again.
5. Admin: block Brew Lab (or block category Coffee, tea and drinks), new order: only Stride. The admin brand list must
   say the same. Undo.
6. Admin: offers off, place a Bogus order (card 1): no banner. Offers on, new order: banner back.
7. Checkout editor: deep link opens Thank You with the block; devtools Network on the Thank You page and portal: no
   request to `uaokecumrzewyrtxzxov`.
8. Then tell the agent: it re-checks in SQL (`t_offer_serve` positions, `t_coupon_allocation`, events, rollup).

## Browser checks by the lead (2026-12-03, real stores, Chrome)

| Check | Result | Evidence |
|---|---|---|
| Shoperks Dev installs on both staging stores, loads embedded in admin (App Bridge, token exchange) | PASS | onboarding rendered inside admin on both stores; t_shop_install rows with is_dev_store from Shopify |
| Onboarding category step saves (Clothing) | PASS | step advanced; host settings show Clothing |
| "Open the editor" deep link opens checkout editor on Thank you with apps panel | PASS | URL .../checkout/editor/profiles/...?page=thank-you&context=apps |
| Editor preview ping detected by the app ("We can see your banner") | PASS | block_seen_at set |
| Banner shows to a real buyer once live (opt-in metafield read by the extension) | PASS | founder's order 6765812646043 Thank You page |
| Portal on staging lists the right offers for that order, in order: Stride, Brew Lab; Clothing brand and no-category brand hidden | PASS | rewards.html for order 6765812646043 |
| Allow same-category: Thread Co appears last on the real order | PASS | Stride, Brew Lab, Thread Co |
| Block Brew Lab: admin list and portal agree (portal shows Stride, Thread Co) | PASS | then unblocked and same-category switched off again |
| Portal and api requests go only to staging | PASS (data) | api calls only to xkzvpkompvtdgudtxmls; one static logo request to www.shoperks.in/logo-final.png (no data) |
| Banner image | FAIL then FIXED in code | px redirected to www.shoperks.in/gift-icon.png (missing); api now uses PORTAL_BASE (commit 2b6b464); staging api redeploy pending |

Findings to fix (low):
- build-staging.sh / rewards.html: logo-final.png still loads from www.shoperks.in on staging; copy the logo into the staging build and rewrite the URL.
- Admin live preview lists Brew Lab before Stride while the real order shows Stride first. Expected if the fairness rotation is per order; confirm and, if so, label the preview "order varies per buyer".
- The LIVE Shoperks app was also installed on shoperks-staging by mistake and its block was saved there; the lead removed the block. Uninstall the live app from shoperks-staging (dev store only; the review store is untouched).

Still needs the founder (checkout or personal data):
1. Redeploy api on staging, then check the banner image on a new order.
2. Claim one offer on the rewards page with his own email; reload shows already claimed; reveal works only with the same email.
3. Offers switched off in the admin, new order: no banner; switched on, new order: banner back.

## Founder checks (2026-12-03, real stores)

| Check | Result |
|---|---|
| Claim an offer on the real order with his email: code STGSHOES15 shown, expiry date, copy button, shop link | PASS |
| Reload: "already claimed"; reveal with a different email refused ("That email does not match"); same email reveals the code | PASS |
| Offers switched off in admin, new order (#803GDPUQW): no banner on the Thank You page | PASS |
| Offers switched back on, new order: banner back; icon after api redeploy | PASS (founder confirmed "all passed") |

Update 1 is verified on real Shopify stores. Remaining U1 items: low findings above (staging logo URL, preview order label, uninstall the live app from shoperks-staging) and H3 (a real partner brand before submitting U1).

## Update 2 platform spikes (staging, 2026-12-03, profile U2: read_orders, optional write_discounts)

Setup notes: `npm run deploy:staging` first failed with "not approved to subscribe to webhook topics containing protected customer data"; fixed by saving a Level 1 declaration (reasons: App functionality, Analytics; no Level 2 fields) in Dev Dashboard, Shoperks Dev, Settings, Protected customer data. Dev stores need no Shopify review. Released shoperks-dev-3. Staging seeded with draft host and advertiser terms (supabase/staging/seed_u2.sql).

| Item | Result | Evidence |
|---|---|---|
| U2-1 Thank You order id = webhook order id | PASS | Portal link `order=6766823145627` (t_order_ingest_log id 10); `orders/create` and `orders/paid` receipts 12:45:10 UTC on shoperks-staging; t_host_order order_id 6766823145627, order_public_id = base64 `shopify:6766823145627:shoperks-staging.myshopify.com`. Earlier orders 6765812646043 and 6766005584027 also matched (picked up by reconcile_orders). |
| U2-2 orders webhooks with include_fields on dev stores before PCD review | PASS (delivery); landing_site with sp token PENDING (needs an order via a /discount/ link) | Receipts processed first attempt, about 2 s after checkout. |
| U2-4 discount link probe | PASS for the fail-safe (`copy` on a password-locked dev store, /discount redirects to /password); `auto` not provable on a locked dev store | t_partner_brand 9: discount_link_mode copy. |
| U2-5 optional write_discounts request and new required read_orders on existing installs | PASS | Both stores showed Shopify's update screen for read_orders on admin open; `app/scopes_update` processed for both. "Allow discount codes" opened the in-admin request for Edit discounts only; app showed "Discount codes allowed". |
| U2-6 cohort discount and bulk codes | IN PROGRESS | After approval: cohort 1 live, discount gid://shopify/DiscountCodeNode/1395076530199, serve 7 days, codes expire 2026-12-31 (28 days); 1 code available, 99 pending bulk import. |

Feature checks so far: Publish offers needs the terms tick; t_legal_acceptance row (advertiser_terms 2026-12-01, user, time); learning consent unticked by default, no row. First offer `pending_review`, not served until approved.
Finding (fixed in ROLLOUT_U2 11.1): cohorts open only after the brand is approved; the doc had "wait for cohort" before "approve".

### Full loop on real stores (2026-12-03, 18:19 to 18:21 IST)
| Step | Result | Evidence |
|---|---|---|
| Claim on host order 6766862008475 | PASS | Webhook `orders/create` 12:48:51 UTC, claim 12:49:01: verified by webhook (no JIT); allocation 3 `claimed`, unique code SP3ZAGZBNM assigned (t_issued_code 1), consent version and SHA-256 stored. |
| U2-6 bulk codes | PASS (bulk add, single use) | 99 codes imported to `available` after `discountRedeemCodeBulkAdd`. Code gave exactly 10% (USD 62.99 on 629.95). Second order with the same code refused by Shopify: "This discount has reached its usage limit". Bulk delete of unassigned codes and `endsAt` across bulk codes: not yet exercised. |
| Redemption matching | PASS | Brand store order 7616541294615 at 12:50:47; webhook 12:50:52; t_redemption 1 `confirmed` (allocation 3, host shop 1, discount 62.99); t_attributed_order 1 `confirmed`, arm `coupon`, matched_by `code` (copy mode, so no sp token); code and allocation `redeemed`; event `redemption` logged. Under 1 s from webhook to confirmed. |

Still open for U2: U2-2 landing_site keeps the sp token and U2-3 auto-apply (need a store without the password page), U2-7 JIT lookup timing, U2-6 endsAt and bulk delete, refund and cancel reversals, lift test, targeting and reminder flags (all off).

## Final U2 staging checks, 2026-12-15 (docs/v2/STAGING_CHECKS_U2_FINAL.md, run by Claude in the founder's Chrome)

| Check | Result | Evidence |
| --- | --- | --- |
| 1a Cancel reverses | PASS | Store B #1003 (code SP9MEA67KK) cancelled in admin: t_redemption 5 `reversed`. reverse_reason was `refunded_full`, not `cancelled`: an admin cancel refunds first, and the first webhook wins. Counting is right; only the reason label differs. |
| 1b Full refund reverses | PASS | Store B #1002 (code SPX56FW55X), second unit refunded: t_redemption 3 `reversed`, `refunded_full`, refunded 1349.91. |
| 1c Partial refund does not reverse | PASS | Same order, first unit refunded: `confirmed`, refunded_amount 674.96. |
| 1d Cancelled host order gives no code | PASS | Store A #1007 (admin order, marked paid) cancelled, then claimed: "Sorry, this perk isn't available right now" (api 409). |
| One claim per order | PASS | Second email on Store A order 6808201822363: "You already claimed your reward for this order". |
| 2 Discount end date on Shopify | PASS | Week 2 discount (gid 1396808318999): active 9 Dec 2026 to 7 Jan 2027 = code_expires_at. |
| 2 Unused codes deleted, new week opened | PASS with fix | Cohort 2 ended early: 98 void and 98 deleted on Shopify, 2 assigned kept, cohort 3 live with 100. One code added by a refill at 12:40 UTC was still importing at the close and stayed `available` in the closed cohort (Shopify showed 3 codes on week 2). Fixed by migration 023 (tick also sweeps closed cohorts). |
| 3 Late notice (U2-7) | PASS | Store A #1006 (admin order): t_host_order row deleted, claim gave SP9MEA67KK at once; row re-added by the JIT lookup at 12:42:42 UTC; no host_order_mismatch in api logs. |
| 4 IP allowlist (Dev app) | PASS | Admin on both stores loads and reads Shopify (Home metrics, banner "Check again", My offers); admin logs all 200, nothing about IPs. One first load of Store B's admin showed "We couldn't load Shoperks" and worked on "Try again" (logs show no failed request): to investigate. |

Draft orders cannot apply Shoperks' bulk-added codes (the admin discount search does not find redeem codes), so code redemptions need real checkouts.

## Edge cases a reviewer may hit, 2026-12-20 (docs/v2/STAGING_CHECKS_U2_EDGE.md, run by Claude in the founder's Chrome)

Staging on the submission build (3750311: migration 023, functions, site). Store C `shoperks-fresh-install` created
2026-12-15, never had Shoperks before. Checkouts by the founder (card 1).

| # | Case | Result | Evidence |
| --- | --- | --- | --- |
| E1 | First install on Store C | PASS | Install screen asks only `read_orders`; admin opened on the first try, no error card; onboarding asks for a category first; `t_shop_install` id 4 created, dev store, INR |
| E2 | Banner before setup | PASS | Block added in the editor shows "Preview only. Buyers do not see this banner until you finish setup"; real checkout #ROKW1WIR5: no banner, no events; order notice stored 5 s after checkout |
| E3 | Finish setup, banner, rewards | PASS | Category saved (home_decor), onboarding detected the block ("We can see your banner"), "You're live"; checkout #YK55TJE3F shows the banner; link opens rewards with 3 offers |
| E4 | Uninstall and reinstall | FIXED (024) | `app/uninstalled` recorded in seconds; rewards for an old order then show "No offers"; reinstall resumes with settings and numbers kept. Bug: Shopify removed the block on uninstall but Home still said "Banner is live" (old impressions). Migration 024 clears block_seen_at on uninstall; health needs it again before "live" |
| E5 | Privacy webhooks | see below | Browser cannot send them (CORS); founder runs the signed CLI trigger and an unsigned curl (STAGING_CHECKS_U2_EDGE.md) |
| E6 | Publish offers without write_discounts | PASS | Terms accepted, "Not now" on the discount permission: My offers shows "Allow discount codes ... Your offers can't show until then", offers cannot be created, scopes stay `read_orders` |
| E7 | Rewards page edge cases | FIXED (rewards.html) | Claim form has no Name field and no reminder box; claim works; reopening shows "You already claimed", wrong email refused, right email shows the same code; no params and unknown shop show "No offers available right now". Bug: "Confirming your order with the store..." spun from the moment the form opened (`.wait{display:flex}` beat `hidden`); fixed with a global `[hidden]` rule and a test |
| E8 | Used code refused | PASS (earlier evidence) | App-created codes are single use, enforced by Shopify (2026-12-03, lesson 17); not repeated |
| E9 | Mobile 390 px | PASS | `e2e/portal-check.mjs` opens rewards, claim and privacy at 390 px in Chromium, no horizontal scroll (18/18, 2026-12-20) |
| E10 | Links | PASS with note | Privacy page: effective 16 December 2026, grievance Ankit Rav, Kalkaji address, no DRAFT; support email shoperks.tech@gmail.com. Terms links point to www.shoperks.in/legal/ (published in ROLLOUT_U2 section 7; 404 on staging expected); check added after section 7 |

Note on staging data: Store C was offered the three shared-code seed deals (max 3 offers) ahead of Store B's unique-code
deal 9. Production has no seed deals; Store A, the review store, gets Store B's single-use codes (2026-12-15 checks).

Retest 2026-12-22/23 on staging at 4e559c8 (migration 024, admin function v3, new site):
E4 PASS (uninstall cleared block_seen_at; after reinstall Home says "Not added. The banner isn't on your Thank You page
yet"). E5 PASS (forged signature 401; customers/data_request, customers/redact, shop/redact signed by Shopify 200 and
processed). E7 PASS (claim form opens without the spinner). Admin opens with the strict iss and dest check. Staging is
complete. Partner Health "Good" since 2026-12-23.
