# Shoperks v2 SCOPE, Update 2 (and what moves to Update 3)

Status: DRAFT for lead review. Author: scope agent (second round). Date: 2026-11-28.
Extends `docs/v2/SCOPE.md` (not replaced). Section numbers like "SCOPE 7.3" point there.
Baseline code: branch `v2/integration` after Update 1 and its review (`docs/v2/review/REVIEW_U1.md`, `docs/v2/ROLLOUT_U1.md`).
Nothing here is deployed or applied. Draft SQL: `supabase/migrations_v2_draft_u2/` (applies cleanly after 001 to 012 on a
local Postgres, twice in a row, with a smoke test of every new function; no table without RLS, no `fn_*` executable by `anon`).
Staging plan: `docs/v2/STAGING.md`.

---

## 0. Decisions at a glance

| Topic | Decision |
|---|---|
| Update 2 content | SCOPE U2 core (WP8 to WP11, refreshed) + targeting layer 1 (affinity, price band, guidance) + friction removal (auto-apply links, one reminder email, 14 to 30 day validity) + consent-gated advertiser learning (ranking term only) + coupon lift test + staging. Still free. |
| Update 3 content | Billing (WP12) and payouts (WP13), both still blocked on pricing, plus buyer personalisation (legal review) and the advertiser "offer insights" page (needs volume). |
| AI/ML rule | No model is trained or fitted on Shopify-derived data. Ranking is a fixed, hand-written formula (Section 1). The only data-adaptive term (an offer's own redemption rate) is used only for advertisers who gave written learning consent. |
| Holdout | The requested "5% of orders see no offers" holdout cannot produce an advertiser report: a buyer who saw nothing can never be linked to an advertiser order (no cross-store identity, by design). Replaced by a **coupon lift test**: per opted-in offer, 5% of serves show the brand with a tracked link but no coupon; both arms are measured by the same landing-page token. If an order-level holdout is ever wanted, the banner is hidden by a rule the extension computes locally (Section 7). |
| Validity | One Shopify discount per offer per serve week ("cohort"), so every buyer gets `validity_days` (14 to 30, default 21) to `validity_days + 7` days. Offers stop showing when fewer than 14 days are left. |
| Unique codes | Issued only for host orders confirmed by the host's signed `orders/create` webhook, with a just-in-time Admin API lookup if the webhook is late. Closes review M5 (fabricated orders). |
| Auto-apply | `https://{advertiser primary domain}/discount/{CODE}?redirect=%2F%3Fsp%3D{token}` when a daily probe shows the route works; otherwise plain link + copy code. Copy code is always shown. |
| Email | Provider-agnostic sender with a mock; Resend recommended (free 3,000 per month, 100 per day). Separate, unticked reminder checkbox. Sent only for claims at hosts whose accepted terms grant customer contact (API Terms 6.2.6). |
| Staging | Separate "Shoperks Dev" app, two new dev stores (host + advertiser), separate Supabase project, separate Vercel project. The extension picks its endpoints from an `env` key in its own metafield, so the same bundle is tested and shipped. Required before the U1 H2 checks too. |
| Migrations | U2 drafts are 013 to 019 (030 is a U3 draft). 013 also removes the production ref hard-coded in 007's job URLs. |

---

## 1. The Shopify AI/ML constraint, applied

Source: Shopify API License and Terms of Use, https://www.shopify.com/legal/api-terms (page dated "Last updated on: October 7, 2026"). Section 2.3.24: developers must not use information derived from the Shopify API, Merchant Data, any Merchant Store or the Services "(including any anonymous, aggregate, or derived forms of data)" to "create, develop, train, fine tune, or improve any machine learning or artificial intelligence systems", except with Shopify's prior written consent or, "solely with respect to Merchant Data" of a specific Merchant Store, that merchant's consent. Shopify staff on the developer forum: "Use cases that only perform inference, and do not train or fine-tune models, are not restricted by the policy" (https://community.shopify.dev/t/clarification-needed-on-ai-ml-restriction-scope-can-merchant-consented-anonymized-data-be-used-for-model-training/31610). No staff answer defines ML or covers aggregate statistics, so we stay conservative.

Working rule for all agents (put it in every WP brief):

| Allowed without any consent | Allowed only with that advertiser's written learning consent | Never (without Shopify's written consent, which we are not seeking) |
|---|---|---|
| Hand-written rules and tables (competitor rule, affinity table, price bands, guidance). | Using an advertiser's own redemption results to rank or choose among that advertiser's own offers. | Any model, prior, weight or threshold fitted on data from more than one merchant. |
| Counts and ratios shown back to the merchant they belong to (reporting is not learning). | Explainable per-offer statistics on that advertiser's own results (Update 3 insights page). | Per-buyer profiles built from Shopify data (orders, hosts, baskets). |
| A fixed formula with hand-set constants applied at request time (inference), for example the U1 claim-rate term. | | Benchmarks computed from our network and shown to other merchants (also API Terms 6.2.8, transfer of derived data). |
| Randomised measurement (lift test) reported to the advertiser it belongs to. | | Sending Shopify data to a third-party AI API that may train on it. |

Notes:
- The U1 score (`score()` in `api/lib/selection.ts`) uses per-offer claim rates pooled across hosts inside a fixed Bayesian formula (prior and constants hand-set, nothing fitted). We treat it as inference. It is listed for legal review (Section 8, item L1) and has a kill switch: flag `ranking_performance_terms` off gives a static ranking (affinity, price band, rotation only).
- The U2 redemption term (`redeemRate`) uses advertiser order data, so it is consent-gated (Section 6.1). Non-consenting advertisers get a neutral constant, never a penalty.
- Buyer interests given on our portal (Update 3) are Shoperks first-party data and are never combined with or stored next to Shopify data (Section 6.2).

---

## 2. Release split

### Update 2: "Unique codes, verified redemptions, better matching" (free)
1. SCOPE U2 core: advertiser role and offers (WP8), discount cohorts and code pools (WP9), order webhooks, verified claims and redemption matching (WP10), advertiser analytics (WP11).
2. Targeting layer 1: affinity boost, price-band fit, discount-depth guidance (WP17).
3. Friction removal: auto-apply links, expiry display, consent v2 (WP18); one reminder email (WP19); validity cohorts (WP9).
4. Permitted learning, part 1: learning consent captured at advertiser onboarding; consent-gated redemption term in ranking (WP20).
5. Coupon lift test and report (WP21).
6. Staging environment (WP15) and real-store verification (WP16).
7. Compliance texts, listing and review package (WP23); integration, review, rollout doc (WP24).

Why this still reviews well: two scopes, each tied to a visible feature (SCOPE 4.2); Level 1 protected customer data only (no names, emails, addresses: `landing_site` is reduced to our token before storage, Section 3.5); no pricing change; the extension change is tiny (an `env` key, STAGING.md section 4).

### Update 3: "Pay per result" (blocked on pricing, unchanged)
- WP12 billing and WP13 host payouts exactly as SCOPE 10 and SCOPE 4.5, 4.6, 7.5. Nothing in Update 2 depends on a price.
- WP22 buyer "Personalise my rewards" (built behind flag `buyer_personalisation`, default off, LEGAL REVIEW REQUIRED).
- WP25 offer insights page for consenting advertisers (per-offer explainable statistics; needs real volume to be useful).
- Optional, only if the founder still wants it after Section 7: an order-level holdout via a local rule in the extension.

---

## 3. Update 2 core, refreshed against the Update 1 code (part A)

### 3.1 What Update 1 changed that Update 2 must respect
| U1 fact (code) | Consequence for U2 |
|---|---|
| Banner is strictly opt-in: `$app:shoperks/config` must be exactly `{"enabled":true}` (`ThankYou.jsx` `configState`, `fn_banner_state`, `fn_banner_synced`). | Any new metafield key (U2 adds `env` for staging) must keep `enabled:true` as the only "on". Unknown `env` = hidden. |
| `/offers` never returns a code; codes return only to the claiming email (`fn_claim_offer`, `fn_claim_reveal`); reveal budget 5 per order per day. | Unique codes inherit this. Reminder emails go only to the email stored on the claim. |
| `already_have`: same email holding the same deal from an earlier order gets that code back; this order stays unclaimed (L4). | With cohorts the earlier code may expire sooner; the portal shows its own `expiresAt`. |
| Rate limits in Postgres (`fn_rate_check`, `t_api_rate`), IP only from `CF-Connecting-IP`, per-host daily claim cap = impressions + 25. | Unchanged. The JIT order lookup counts against the same claim limits (no extra Admin calls per retry beyond 1 per pid per minute). |
| `host_no_category`, uncategorised brands never shown, NULL category elements rejected (M1). | Advertiser categories are set by the advertiser in U2; the same trigger and `hasValidCategories` guard them. First offer still `pending_review`. |
| Migrations 001 to 008, 010 to 012 (no 009); re-applying the full set is a no-op. | U2 drafts are 013 to 019, written to the same rule (verified: applying all drafts twice is clean). |
| 007 hard-codes the production project ref in job URLs. | Draft 013 moves job URLs to a Vault secret `functions_base` read at run time (needed for staging, harmless in prod). |
| Thank You extension hard-codes `API_BASE` and `PORTAL_BASE`; admin build hard-codes the client id; portal and `vercel.json` hard-code the project URL. | WP15 adds env plumbing (STAGING.md section 4). |
| `t_partner_deal.min_order_amount` = minimum HOST order to show an offer; `redeem_min_subtotal` = advertiser's discount minimum (003). | The price band (4.2) uses `redeem_min_subtotal`; `min_order_amount` stays a hard host-side threshold. |

### 3.2 App config (`shopify.app.shoperks.toml`) for Update 2
```toml
[access_scopes]
scopes = "read_orders"
optional_scopes = [ "write_discounts" ]
use_legacy_install_flow = false

[[webhooks.subscriptions]]
uri = "https://uaokecumrzewyrtxzxov.supabase.co/functions/v1/webhooks"
topics = [ "orders/create", "orders/paid", "orders/cancelled" ]
include_fields = [ "id", "admin_graphql_api_id", "created_at", "currency", "total_price", "current_total_price",
                   "financial_status", "cancelled_at", "discount_codes", "landing_site" ]

[[webhooks.subscriptions]]
uri = "https://uaokecumrzewyrtxzxov.supabase.co/functions/v1/webhooks"
topics = [ "refunds/create" ]
include_fields = [ "id", "order_id", "created_at", "transactions" ]
```
`landing_site` is new versus SCOPE 4.3. It can carry other tools' query parameters, so the `webhooks` function replaces it with `{"sp": "<token>"|null}` in the parsed body **before** `fn_webhook_receive` stores the receipt (HMAC is checked on the raw bytes first). The raw URL is never stored or logged. If WP16 finds `landing_site` is not delivered (or deprecated) in API version 2026-10, the fallback is GraphQL `order { customerJourneySummary { firstVisit { landingPage } } }` in the reconcile job; if neither works, the lift test stays off (flag) and nothing else changes.

Existing installs: adding a required scope means each merchant approves it on their next admin open (managed install). Until then `host.canVerifyOrders = false` and unique-code offers are not served on that host (reason `host_unverifiable`), so buyers never see an offer they cannot claim. Legacy shared-code offers keep working as in U1.

### 3.3 WP8 Advertiser brand, offers, terms and consent (refresh of SCOPE WP8)
Changes versus SCOPE 6.1 and UX 4.3, 4.4:
- `POST /advertiser/enable` now requires `{acceptTerms:{version}, learningConsent:{version}|null}`. Terms acceptance is mandatory; learning consent is a separate, unticked checkbox (Section 6.1). Both stored in `t_legal_acceptance` with the Shopify staff user id from the ID token `sub`, timestamp and the document version (whose text hash is in `t_legal_doc`).
- Reads `shop { primaryDomain { host } }` (no scope) into `t_shop_install.primary_domain`, then queues a discount link probe (5.1).
- Offer form: no free "valid till" date. Fields: discount type and value, minimum spend (`redeemMinSubtotal`), title, total coupons, `validityDays` (14 to 30, default 21), end date (serving stops), optional code prefix, `liftTest` checkbox (default on, Section 7; the advertiser can untick it). The form shows discount guidance (4.3) and a plain sentence: "Every buyer gets at least {validityDays} days to use their code."
- First offer of a brand is `pending_review`; Shoperks approves in SQL (SCOPE open question 4 still applies).
- Advertisers without a Shoperks host role: the brand profile requires 1 to 3 categories (same taxonomy, same trigger).
- `PUT /advertiser/brand` accepts `discountLinkForceCopy` (the advertiser can turn auto-apply off).
- Acceptance: as SCOPE WP8, plus: enabling without `acceptTerms` returns 400 `terms_required`; an acceptance row exists with version and `accepted_by`; revoking learning consent (`PUT /advertiser/consent {learning:false}`) sets `revoked_at` and the very next `/offers` uses the neutral redemption term for that brand.

### 3.4 WP9 Discount cohorts and code pools (refresh of SCOPE 7.3)
SCOPE 7.3 creates one Shopify discount per offer version. Shopify gives one `endsAt` per code discount (all its redeem codes share it), so a single discount cannot give every buyer a 14 to 30 day window. Change:
```
cohort k of deal d: serve window [serve_from_k, serve_until_k), length cohort_days (7)
                    code_expires_at_k = serve_until_k + validity_days      (Shopify discount endsAt)
one Shopify code discount per cohort: discountCodeBasicCreate(title "Shoperks: <title> v<version> w<k>",
    endsAt = code_expires_at_k, usageLimit 1, appliesOncePerCustomer, minimum subtotal, combinesWith)
codes: SCOPE 7.3 generation and discountRedeemCodeBulkAdd (250 per call), tagged with cohort_id
jobs/code_pool_refill (every 10 min):
   open cohort k+1 24 h before serve_until_k (create discount, import first batch)
   at serve_until_k: cohort k -> closed; unassigned codes -> void + discountCodeRedeemCodeBulkDelete
   size each cohort batch to max(pool_low_watermark, 3 x claims_last_24h x cohort_days / 7), capped by max_claims left
claim: fn_claim_offer_v2 voids stale codes of closed cohorts, then fn_claim_offer pops an available code
selection: for unique deals validTill := current cohort code_expires_at, availableCodes := codes left in it;
           no live cohort -> excluded ("no_codes")
```
Buyer window: between `validity_days` and `validity_days + 7` days (default 21 to 28). Shopify cost: one extra discount per offer per week. Last cohort: `serve_until` = offer end date. Versioning rules of SCOPE 7.3 (value change = new version) still hold; each version has its own cohorts. Shared-code legacy deals keep their fixed `valid_till`.
Acceptance adds: a claim in cohort 1 and a claim in cohort 2 get different codes with different expiries, each `>= now + validity_days`; after `serve_until`, unassigned cohort codes are void in the DB and deleted on the dev store; no claim ever receives a void code (concurrency test: 50 parallel claims across a cohort boundary).

### 3.5 WP10 Order webhooks, verified claims, redemption and token attribution (refresh of SCOPE 7.4)
Additions to SCOPE 7.4:
```
POST /webhooks (orders/*):
  verify HMAC on raw bytes
  body.landing_site -> {sp: extractSp(landing_site)} ; drop referring_site if present   (before storing the receipt)
  process:
   (a) host side: upsert t_host_order; mark claims verified (unchanged)
   (b) advertiser side, discount codes: unchanged (t_redemption)
   (c) advertiser side, token: if sp matches t_offer_serve.ref_token and that serve's deal belongs to a brand whose
       shop_id = this shop and order created within lift.window_days of served_at:
         upsert t_attributed_order(advertiser shop, order id, serve pid, deal, arm, matched_by, total, currency, created_at)
       if a Shoperks code of the same deal was also used: matched_by = token_and_code
       code without token (buyer typed the code later): matched_by = code
   orders/paid, orders/cancelled, refunds/create: same status transitions as t_redemption (confirmed, reversed)
extractSp(url): parse as URL relative to https://x/, read sp from the query, and also from an encoded
  redirect parameter (/discount/CODE?redirect=%2F%3Fsp%3Dabc). Accept only ^[0-9a-f]{16}$.

POST /claim for a unique-code deal (handler, before fn_claim_offer_v2):
  if ctx.hostOrder is null:
     if host.canVerifyOrders and rate key "jit:<pid>" allows (1 per 60 s):
        GraphQL on the HOST store (host token, 2 s timeout):
          order(id:"gid://shopify/Order/<orderId>"){ id createdAt displayFinancialStatus cancelledAt
                                                    currentTotalPriceSet{shopMoney{amount currencyCode}} }
        found -> upsert t_host_order (same as the webhook would)
  fn_claim_offer_v2(..., p_require_verified = true)
  'order_unverified' -> 409 {error:"order_unverified", retryAfter:4}; the portal shows "Confirming your order
  with the store..." and retries up to 5 times, then "We could not confirm this order yet. Try again in a minute."
```
The order id in the pid must equal the webhook order id (WP0 spike 2, now WP16 item U2-1). This is the one assumption the whole of U2 attribution rests on.
Acceptance adds: a fabricated pid (no host order on the store) never receives a unique code, even after retries; a real order whose webhook is delayed gets its code through the JIT lookup; a token-only advertiser order creates one `t_attributed_order` with `matched_by = token`; the stored receipt contains no `landing_site` string.

### 3.6 WP11 Advertiser analytics (refresh)
SCOPE WP11 plus: `/metrics?role=advertiser` (currently 403 `advertiser_not_enabled`) enabled for shops with `advertiser_enabled_at`; new columns in `t_daily_metrics` (`shop_clicks`, `attributed_orders`, `reminders_sent`, draft 016) filled by the rollup; offer page shows the buyer expiry rule, cohort status ("Codes for this week: 412 left"), and the lift report (Section 7) when the offer is in the test. Host breakdowns only by host category, never host names (SCOPE 8 privacy rule).

---

## 4. Targeting layer 1: context, not person (part B)

All three are hand-written data, editable by the founder in the Supabase dashboard (no ops UI in v2), and none uses buyer identity.

### 4.1 Category complementarity (affinity) table
- Table `t_category_affinity(host_category, brand_category, weight 1..3, note)`, directional, `host_category <> brand_category` (draft 019, seeded with 77 rows, for example clothing to footwear 3, bags 3, jewellery 2, eyewear 2, fragrance 2, grooming 1).
- For a host with categories H and a brand with categories B: `w = max(weight(h, b) for h in H, b in B)`, 0 when no row.
- Ranking factor: `affinityFactor = 1 + affinity_step * w` (`affinity_step` 0.15, so 1.00 to 1.45). Config `t_targeting_config.ranking`.
- Editing: change rows in the dashboard; effective on the next `/offers` (the context reads the table each request; the 60 s metrics cache does not include it).

### 4.2 Price-band fit
`r = redeemMinSubtotal / hostOrderAmount`, only when the host order amount is known (verified `t_host_order.total_price` first, URL amount second) and currencies match (already required). Thresholds in `t_targeting_config.price_band`:

| r | Effect |
|---|---|
| `redeemMinSubtotal = 0`, or amount unknown | factor 1.0 |
| r <= 1.5 | factor 1.0 |
| 1.5 < r <= 3 | factor 0.75 |
| 3 < r <= 6 | factor 0.5 |
| r > 6 | hidden, reason `price_band` |

Example: a buyer who spent INR 800 is never shown "INR 300 off on orders over INR 5,000" (r = 6.25).

### 4.3 Discount-depth guidance (advertiser offer form)
- Table `t_discount_guidance(category | null, unit, typical_min, typical_max, source_name, source_url, as_of, note)`; `source_url` and `as_of` are mandatory. It ships **empty**: the founder adds rows from public sources he has read. We do not invent numbers here.
- `GET /api/admin/advertiser/guidance?category=` returns the rows for the brand's categories plus the label "Guidance from public sources, not from Shoperks or store data", each with its link and date.
- With no row: generic text only: "Most first-order offers are a clear percentage off or a round amount off. Make sure the minimum spend fits a normal order in your store."
- Pure arithmetic shown next to the value field (no data): "On a INR 1,000 order this is INR 150 off."
- Warnings (not errors): value below 5% or above 50%; minimum spend more than 3x the advertiser's own typical order is not computable without data, so instead: "Buyers from other stores often spend less than your regulars. A high minimum hides your offer from many of them" whenever `redeemMinSubtotal > 0`.
- Never computed from our network (API Terms 2.3.24 and 6.2.8).

### 4.4 How it combines with the competitor rules and fairness (`api/lib/selection.ts`)
Order of evaluation. Hides first, always; boosts only reorder what survived; the tier key (same-category opt-ins last) is sorted before the score, so no boost can lift a tier-1 offer above a tier-0 offer.
```
evaluateDeal(d):                                   -- returns a hide reason or null, plus tier
  1. supply rules (unchanged U1 list: not_live ... no_website)
     + unique deal and (validTill null or no codes in the current cohort)   -> "no_codes"
     + unique deal and not host.canVerifyOrders                              -> "host_unverifiable"
  2. host controls: brandRuleReason (blocked brand, manual approval, uncategorised, blocked category,
     same category without opt-in)              -- competitor exclusion ALWAYS wins, before any targeting
  3. order level: currency_mismatch, below_min_order (host threshold)
  4. NEW validity: daysLeft(validTill) < validity.min_days_left_to_serve (14)  -> "valid_till_soon"
       (replaces MIN_VALIDITY_MS = 3 days; applies to legacy shared deals too)
  5. NEW price band: flag targeting_price_band and r > low_upto                -> "price_band"
  6. lift arm: decided after eligibility (Section 7); never hides, only changes the card mode
  tier := same category (opted in) ? 1 : 0

score(d):
  claimRate  := flag ranking_performance_terms ? (claims30d + 1) / (serves30d + 20) : 0.05
  redeemTerm := (flag advertiser_learning and brand.learningConsent)
                  ? (redemptions90d + 1) / (claims90d + 4)          -- that advertiser's own results only
                  : ranking.redeem_neutral (0.25)                  -- same as a brand-new offer; never a penalty
  base := claimRate * (0.5 + redeemTerm)
  if serves30d < 200: base := max(base, 0.05 * (0.5 + redeemTerm))  -- exploration floor (fairness, unchanged)
  base := base * affinityFactor(d) * priceFactor(d) * interestFactor(d)   -- interestFactor = 1 in U2
  return base * (0.85 + 0.30 * u(pid, d))                             -- deterministic rotation, unchanged

sort by (tier asc, score desc, serves24h asc, dealId asc); one deal per brand; take maxOffers
```
Properties (each has a test below): a hidden offer can never come back through a boost; the same-category tier stays last whatever its boosts; the rotation still flips order between equal offers across orders, but cannot overturn a full affinity step (1.45 x 0.85 > 1.00 x 1.15); a non-consenting advertiser's score does not depend on its redemption data.

Note on `useRedeemRate`: U1 code has `ScoreOptions.useRedeemRate` (false in U1, redeemRate = 1). U2 replaces it with the per-brand rule above. Because the neutral value changes from 1 to 0.25 for every brand at once, relative order among non-consenting brands is unchanged.

### 4.5 New selection test cases (continue SCOPE 7.1's 1 to 16)
Fixtures: host H categories {fashion_apparel}; affinity rows (fashion_apparel, footwear, 3), (fashion_apparel, kitchen_dining) absent; brands F {footwear}, K {kitchen_dining}, S {fashion_apparel}; all INR, identical stats unless stated; host order INR 800 verified.

17. Affinity: F ranks above K for every pid in a sample of 200 pids (w=3 beats the rotation).
18. Affinity never un-hides: host blocks category footwear: F hidden (`blocked_category`) despite w=3. Host blocks brand F: hidden (`blocked_brand`).
19. Competitor rule wins: S same category, best stats, a (fashion_apparel, fashion_apparel) row cannot exist (CHECK); with `allowSameCategory=false` S is hidden; with `true` S is shown last even with the highest score and an interest boost.
20. Manual approval: affinity does not bypass `not_approved`.
21. Price band hide: F with `redeemMinSubtotal` 5,000 (r = 6.25): hidden, reason `price_band`.
22. Price band down-rank: F min 3,000 (r = 3.75, factor 0.5) vs K min 0 with equal base: F's combined factor is 0.5 x 1.45 = 0.725, and 1.0 / 0.725 = 1.38 exceeds the largest rotation ratio 1.15 / 0.85 = 1.35, so K ranks first for every pid (assert over 200 pids).
23. Price band, unknown amount (no host order, no URL amount): no effect.
24. Price band order of reasons: USD deal on an INR order: `currency_mismatch`, not `price_band`.
25. Validity: unique deal whose current cohort expires in 13 days: hidden `valid_till_soon`; 15 days: shown. Shared legacy deal valid 10 days: hidden (rule now 14, was 3).
26. Unique deal with no live cohort (`validTill` null): hidden `no_codes` (guards `Date.parse(null)` being NaN).
27. Host without `read_orders`: unique deals hidden `host_unverifiable`; shared deals still shown.
28. Consent: brands A (consent) and B (no consent) with identical stats except redemptions90d: changing B's redemptions90d from 0 to 50 leaves B's score unchanged; changing A's changes A's score.
29. Revoked consent: A's acceptance revoked: A's score equals the neutral-term score.
30. Flag `ranking_performance_terms` off: scores ignore claims and serves (two deals with very different claim rates tie before rotation).
31. Flag `targeting_affinity` off: F and K tie before rotation; flag `targeting_price_band` off: test 21's deal is shown.
32. `/host/brands` agreement: every hide reason above that is brand level (affinity has none) shows the same visible state as `/offers` for an order with amount unknown (`price_band` never appears there because the amount is unknown); existing DB test "visible in dashboard == served" extended with the new fixtures.
33. Determinism: same pid twice gives identical order, identical serve rows and identical arms (lift).

Lift cases are in Section 7.4.

---

## 5. Friction removal (part C)

### 5.1 Auto-apply discount links
Format (Shopify Help Center, "Managing discount codes", https://help.shopify.com/en/manual/discounts/managing-discount-codes): the shareable link ends in `/discount/<code>`; to land elsewhere, `/discount/<code>?redirect=/new-path`. Same page: a link carries a single discount, works only for active discounts, and the discount stays applied to the cart until removed. The page does not cover headless or custom storefronts.

Our link (coupon arm, `link_mode = auto`):
```
https://{discount_link_host}/discount/{encodeURIComponent(CODE)}?redirect={encodeURIComponent("/?sp=" + refToken)}
```
- `discount_link_host` = advertiser `primary_domain` (custom domains are fine when they serve the Online Store; the route is part of the Online Store, so it follows the shop's domain).
- Headless (Hydrogen or custom front ends) and stores without an Online Store channel may not implement `/discount/*`. We do not guess: `jobs/discount_link_probe` (daily, and right after advertiser enable) requests `https://{host}/discount/SPPROBE?redirect=%2F` with `redirect: manual` from the edge function. `auto` only if the answer is a 3xx whose `Location` is on the same host and ends in `/` (Online Store behaviour; an unknown code still redirects). Anything else (404, 200 page, other host, timeout) sets `copy`. The probe never uses a real code.
- `copy` mode: "Shop at {brand}" goes to `website` with `sp` appended (`URL` API, keeps existing params), and the code is shown with a Copy button and "Paste this code at checkout".
- Copy code is always visible in both modes (the link can fail silently: cart rules, code already used, discount not combinable).
- The advertiser can force `copy` (`discountLinkForceCopy`), for example if their theme strips the parameter.
- Acceptance (WP18 + WP16): on the staging advertiser store the link applies the code at checkout and lands on `/?sp=<token>`; the probe marks a store with the Online Store `auto` and a host returning 404 `copy`; link builder unit tests cover codes with `-`, prefixes, and an `sp` token that survives double encoding.

### 5.2 Expiry reminder email
- Who: the buyer who claimed, only if they ticked the separate reminder checkbox. One email per claim, ever (`unique(allocation_id, kind)`).
- When: `due_at = greatest(expires_at - 3 days, allocated_at + 1 day)`; not queued if that leaves less than 1 day; skipped at send time if: flag off, contact purged or redacted, buyer unsubscribed, code already redeemed (U2 knows), less than 12 h left, or the host store has not accepted host terms that grant customer contact (6.2.6 gate). Daily cap 90 (Resend free tier is 100 per day); the rest wait for the next hourly run while still valid.
- Content: brand, offer title, code, "Use by {date}", the auto-apply or plain link, plain-text and minimal HTML parts, sender `Shoperks Rewards <rewards@mail.shoperks.in>` (subdomain keeps the root domain's reputation separate), footer "You asked for one reminder when you claimed this coupon. Unsubscribe" and the postal address of SHOPERKS PRIVATE LIMITED. No host store name, no other offers (it is a transactional reminder, not marketing).
- Unsubscribe: `List-Unsubscribe: <https://www.shoperks.in/unsubscribe.html?t=..>, <https://{ref}.supabase.co/functions/v1/api/unsubscribe?t=..>` plus `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058, https://www.rfc-editor.org/rfc/rfc8058). Token = base64url(iv + AES-256-GCM(contact_hash)) + "." + HMAC-SHA256 over the first part, both keys derived from `UNSUB_SECRET` (review U2 L1: the URL never carries the plain hash of the email); constant-time check before decrypting. `POST /api/unsubscribe` answers 200 plain text (Supabase rewrites HTML to text/plain, CLAUDE.md lesson 6), and the static `unsubscribe.html` on shoperks.in posts to it for humans.
- Provider-agnostic: `supabase/functions/_shared/email.ts`
  ```ts
  export interface EmailMessage { to: string; subject: string; text: string; html: string;
    headers: Record<string, string>; tags: Record<string, string>; idempotencyKey: string }
  export interface EmailSender { name: string; send(m: EmailMessage): Promise<{ id: string }> }
  // ResendSender (POST https://api.resend.com/emails, Idempotency-Key header), SesSender (SESv2 SendEmail),
  // MockSender (keeps messages in memory for tests and in t_email_outbox.provider='mock' on staging)
  export function senderFromEnv(env): EmailSender   // EMAIL_PROVIDER = mock | resend | ses
  ```
  `idempotencyKey = "rem:" + outbox_id`. Staging uses `mock` by default plus `EMAIL_ALLOWLIST` (comma list of addresses that may receive real mail).
- Provider choice: **Resend** (free 3,000 emails per month and 100 per day, 3 domains; Pro USD 20 per month for 50,000: https://resend.com/docs/knowledge-base/what-is-resend-pricing). Simple HTTP API from Deno, idempotency keys, DKIM on our domain. Amazon SES is the cost fallback at volume (https://aws.amazon.com/ses/pricing/, available in ap-south-1) but needs AWS account setup and sandbox exit. Both process email addresses outside India: list the provider as a sub-processor in the privacy policy.
- Consent text (portal claim form, both shown, second unticked):
  1. Required (existing box, reworded): "I agree that Shoperks may use my email to give me this coupon and to show it again if I come back. I accept the Privacy Policy and Terms. Shoperks never sells my details or shares my email with any store."
  2. Optional: "Email me one reminder before this coupon expires. (One email only. You can unsubscribe.)"
  The texts are versioned (`t_legal_doc` docs `buyer_claim_consent`, `buyer_reminder_consent`); the portal sends the version it showed; unknown versions are refused (`consent_version_unknown`).
- WhatsApp: out of scope.

### 5.3 Validity window
- Advertiser picks `validityDays` 14 to 30 (default 21). Buyer window: `validityDays` to `validityDays + 7` days (cohorts, 3.4).
- An offer is never shown with fewer than 14 days left (all offers, including legacy shared ones).
- Shown clearly: portal offer card "Use within {validityDays}+ days"; after claim "Use by 15 Dec 2026 (17 days left)" in the buyer's locale with the date in words (no countdown timer: req 5.6.6 is about checkout, but we avoid timers everywhere); reminder email repeats it; advertiser form explains the rule in one sentence.

---

## 6. Permitted learning (part D)

### 6.1 Advertiser learning consent (Update 2: capture + ranking term; Update 3: insights page)
- Onboarding (WP8): separate unticked checkbox under the terms checkbox: "Use my own offers' results to show my offers better. Shoperks uses only my store's results for this, never other stores' data, and never shares my results with other brands. I can turn this off any time in Settings." Linked clause in the Advertiser Terms (WP23). Stored in `t_legal_acceptance` (`doc = advertiser_learning_consent`, version, `accepted_by`, `accepted_at`; revoke sets `revoked_at`). Settings shows the state and a toggle.
- What it unlocks in U2: only the per-brand `redeemTerm` in Section 4.4: the offer's own `(redemptions90d + 1) / (claims90d + 4)`. Constants are hand-set, nothing is fitted. It is used to rank that advertiser's offers (including which of its own offers wins the one-per-brand slot).
- Is this ML? It is a fixed formula (smoothed ratio) evaluated at request time, so arguably inference only. We still keep it behind the consent flag because it is the first place where advertiser order data changes what we show, and that is the use the API Terms carve out for merchant consent.
- Update 3 (WP25): offer insights page for consenting advertisers: redemption rate and revenue per claim for each of their offers, split by discount depth, host order value band and host category bucket (never host names), with Wilson intervals and "not enough data" below 30 claims. Explainable statistics only. A method that fits parameters (regression, bandit posteriors updated over time, any trained model) counts as ML in our rule: allowed only on that one advertiser's data, behind the same consent, and listed by name in the consent text before it ships. LEGAL REVIEW item L3: whether host category or order band (context from other merchants' orders) may be a split dimension; if not, WP25 shows per-offer totals only.
- No cross-merchant pooling anywhere: no shared priors learned from all advertisers, no benchmarks across brands.

### 6.2 Buyer "Personalise my rewards" (Update 3, flag off, LEGAL REVIEW REQUIRED)
- Portal panel, collapsed by default: "Tell us what you like" with up to 5 category chips, a consent checkbox ("Save my choices on this device so my rewards match what I like. Shoperks keeps only these choices, not my orders or email. I can delete them any time.") and "Delete my choices".
- Storage: `t_buyer_pref` (draft 030): interests, consent version, timestamps, and the SHA-256 of a random 32-byte token kept in the buyer's browser (`localStorage` on shoperks.in, our own first-party site, not the embedded admin). No pid, no host, no order, no email, no claim link: the schema has no column for them. Unused for 12 months: deleted.
- Use: `interestFactor = 1.25` when a brand category is in the buyer's interests; after hides, inside the tier (Section 4.4). Session-only use (interests sent with `/offers` without saving) is also behind the flag.
- Never shared with merchants, never in dashboards, never combined with Shopify data at rest. Deletable from the portal and by email request.
- LEGAL REVIEW REQUIRED before the flag is turned on: DPDP Act 2023 (consent notice, purpose, withdrawal, grievance contact); Shopify API Terms 2.3.17 (data the app collects about buyers of a merchant's store may have to be synced to that merchant's admin) and 6.2.6 (contacting customers), applied to data a buyer gives on our site after following a merchant's Thank You page link.

---

## 7. Measurement (part E)

### 7.1 Why the order-level "no offers" holdout does not work here
A holdout compares outcomes with and without exposure. Our outcome is an order on the advertiser's store. For an exposed buyer we see it (their code, their token). For a holdout buyer we would need to recognise the same person on a different merchant's store, which needs a cross-store identity (email or customer match across merchants). We deliberately have none: Level 1 data only, buyer emails never matched against store data, and API Terms 6.2.8 forbids moving one merchant's data to another. So the holdout arm's redemption is zero by construction and its revenue unobservable: the "incrementality report" would be meaningless. We should not build it.

### 7.2 If an order-level holdout is ever wanted: banner hidden by a local rule (decision)
Trade-off:
| | Portal shows "no rewards this time" | Banner hidden by a rule the extension computes locally |
|---|---|---|
| Buyer | Sees a promise ("Claim one exclusive offer"), clicks, gets nothing. Feels broken. | Sees a normal Thank You page. |
| Host trust and App Review | A reviewer can hit the empty page; hosts get complaints. | Nothing visible. |
| Change the rate | Server-side, instant. | Needs a metafield value (`h` basis points in `$app:shoperks/config`), readable by the extension without network. |
| Impression data | Logged. | Holdout orders send no beacon; the denominator comes from host `orders/create` webhooks, assigned with the same hash server-side. |
**Pick: hide the banner locally** (FNV-1a 32-bit of `shop:orderId`, same function in the extension and in SQL/TS, test vectors shared). Not built in U2.

### 7.3 What we build instead: the coupon lift test (Update 2, flag `lift_test`, per offer opt-in)
Question it answers for the advertiser: "How many more orders and how much more revenue does my coupon bring, compared with just showing my brand to the same kind of buyer?"
- Unit: one serve (order x offer). Assignment: `bucket = hash32("lift:" + pid + ":" + dealId) mod 10000`; arm `link` when `deal.liftTest and flag lift_test and bucket < deal.liftControlBp` (default 500 = 5%), else `coupon`. Decided at first serve and stored in `t_offer_serve.arm`; later requests reuse the stored arm (`serveArms` in the context).
- Coupon arm: unchanged experience; the "Shop" link also carries `sp=<token>`.
- Link arm: same card, same position rules, but "Visit {brand}" with `sp=<token>` and no claim form; copy: "Discover {brand}". The order still has its other offers (it is per offer, not per order), so the banner promise holds. `/claim` for that pid and deal answers 409 `not_available`.
- Outcome (primary, same for both arms): confirmed advertiser orders whose landing URL carried that serve's token, within 30 days of the serve (`t_attributed_order`, `matched_by` token or token_and_code). Secondary: any attributed order (token or code); the coupon arm gets extra credit there (codes survive new sessions), so it is labelled "includes code-only orders" and never used for the lift claim.
- Cost to the advertiser: 5% of that offer's serves carry no coupon. Opt-in, default off, explained in the form.

### 7.4 Report and statistics (WP21, no ML)
Per offer, per arm (from `fn_lift_counts`, draft 016): `n` serves, `x` token-attributed orders, `S` and `Q` (sum and sum of squares of order totals), claims.
- Order rate `p = x / n`; difference `d = p_coupon - p_link` with a 95% Newcombe hybrid score interval (Wilson interval per arm, z = 1.96): `L = d - sqrt((p1 - l1)^2 + (u2 - p2)^2)`, `U = d + sqrt((u1 - p1)^2 + (p2 - l2)^2)`.
- Revenue per serve: `m = S / n`, `var = (Q - S^2 / n) / (n - 1)`; difference CI `dm +/- 1.96 * sqrt(var1/n1 + var2/n2)` (Welch, normal approximation).
- Incremental orders per 1,000 serves: `1000 * d` with its CI. Relative lift `p1/p2 - 1` shown only when `x_link >= 10`.
- Minimum-sample warnings (`t_targeting_config.lift`): "Not enough data yet" if `n_link < 1000` or `x_coupon + x_link < 30` or `x_link < 5`; "No clear difference yet" when the CI includes 0; otherwise "Your coupon added about N orders per 1,000 views (range A to B)".
- Copy states the limits: last-click within one browser session for both arms; orders on other devices are missed equally in both arms.
Tests (WP21): arms deterministic and close to 5% over 100,000 synthetic pids (within 0.3 points); a stored arm is reused after `liftControlBp` changes; link-arm claim refused; CI functions match reference values computed independently (fixtures in the test file); warnings fire at the thresholds; a token from deal X used on another brand's store is not attributed.

---

## 8. Shopify and legal compliance notes (new in this document)

| Topic | Rule | How U2 complies | Source |
|---|---|---|---|
| AI/ML | No training or improving ML on Shopify-derived data, even aggregate, without Shopify's consent or (for that merchant's data) the merchant's consent. | Section 1 matrix; consent-gated redemption term; static guidance; no cross-merchant statistics. | https://www.shopify.com/legal/api-terms (2.3.24); forum answer linked in Section 1 |
| Data transfer | No transfer of data received from Shopify (including derived) to third parties except as necessary to provide the app. | Advertisers see only aggregates of their own offers, broken down by host category; no network benchmarks. | API Terms 6.2.8 |
| Contacting customers | "not communicate with Customers directly or indirectly, provided however that Developer may contact Customers if Developer has obtained consent to do so in the Merchant Agreement". | Buyer opts in on our portal; host terms (merchant agreement) get a clause allowing it; reminders sent only for hosts that accepted that version (`grants.customer_contact`). LEGAL REVIEW L2. | API Terms 6.2.6 |
| Data the app collects about buyers | Public apps must sync certain customer data they collect on behalf of merchants to the merchant admin. | Claim emails are collected by Shoperks for Shoperks' own service, on shoperks.in, and never given to any merchant (privacy promise). LEGAL REVIEW L2 to confirm 2.3.17 does not apply; if it does, U2 must not ship reminder storage until resolved. | API Terms 2.3.17; SCOPE 4 row 5.1.5 |
| Discount links | `/discount/<code>?redirect=<path>`; one discount per link; active discounts only. | Probe before `auto`; copy code always shown; only our own app's codes. | https://help.shopify.com/en/manual/discounts/managing-discount-codes |
| Scopes | Minimum data; `read_orders` justified per feature. | SCOPE 4.2 text plus: "...and to confirm a reward only for a real order before a single-use code is issued." | API Terms 2.3.14; SCOPE 4.2 |
| PCD Level 1 | No name, email, phone, address fields. | `include_fields`; `landing_site` reduced to our token before storage. | https://shopify.dev/docs/apps/launch/protected-customer-data |
| Email | One-click unsubscribe headers; sender identity; India: DPDP consent and withdrawal. | 5.2; versioned consent; suppression list. | RFC 8058; DPDP Act 2023 (MeitY) |
| Checkout extension | No countdown timers, no self-promotion (5.6.3, 5.6.6). | No new banner content in U2 (only an `env` key read at runtime). | SCOPE 4 |

Legal review list (for a lawyer, not a founder decision):
- L1: the U1 claim-rate term (fixed formula over pooled per-offer counts) as "inference only". Kill switch exists.
- L2: reminder emails under API Terms 6.2.6 and 2.3.17, and the new host-terms clause wording.
- L3: context dimensions in WP25 insights (host category, order band).
- L4: buyer personalisation (6.2) under DPDP and API Terms 2.3.17, 6.2.6. Blocks Update 3 WP22 launch.
- L5: advertiser terms and learning consent text (WP23 drafts).

---

## 9. Data model changes (draft SQL in `supabase/migrations_v2_draft_u2/`)

| File | Owner | Contents |
|---|---|---|
| `20261128000013_u2_env_flags.sql` | WP15 | `t_feature_flag` + `fn_flag`; `t_targeting_config` (ranking, price band, validity, email, lift numbers); `app_private.fn_schedule_job` reading `functions_base` and `jobs_secret` from Vault at run time; U1 jobs re-pointed. |
| `20261128000014_u2_advertiser_terms.sql` | WP8 | `t_shop_install.advertiser_enabled_at, primary_domain`; brand link fields (`discount_link_mode/_force_copy/_checked_at/_host`); `t_legal_doc` (versioned texts with hash and grants); `t_legal_acceptance`; `fn_legal_active/accept/revoke`; `t_partner_deal.validity_days`. |
| `20261128000015_u2_discount_cohorts.sql` | WP9 | `t_discount_cohort`; `cohort_id` on codes and import jobs; `t_coupon_allocation.expires_at`; `fn_current_cohort`, `fn_void_stale_codes`; jobs `code_pool_refill`, `reconcile_orders`, `discount_link_probe`. |
| `20261128000016_u2_attribution_lift.sql` | WP10 (schema), WP21 (logic) | `t_offer_serve.ref_token, arm`; `t_partner_deal.lift_test, lift_control_bp`; `fn_record_serves_v2` (returns tokens); `t_attributed_order`; `fn_lift_counts`; new `t_daily_metrics` columns; enum value `shop_click`. |
| `20261128000017_u2_claim_consent.sql` | WP18 | consent columns on claims; `fn_claim_offer_v2` (consent versions, `order_unverified`, stale code voiding, buyer expiry, link mode, token). Wraps `fn_claim_offer`. |
| `20261128000018_u2_email_reminders.sql` | WP19 | `t_email_suppression`, `t_email_outbox` (one per claim), queue trigger, `fn_email_claim_batch` (all skip rules), `fn_email_finish`, `fn_email_unsubscribe`; job `email_reminders`. |
| `20261128000019_u2_targeting_context.sql` | WP17 | `t_category_affinity` (77 seed rows), `t_discount_guidance` (empty, source mandatory), `fn_host_context_u2` (affinity, config, flags, `canVerifyOrders`, per-deal U2 fields, cohort expiry and stock, `learningConsent`), `fn_offer_context` (+ `serveArms`, verified host order) and `fn_host_brand_context` on top of it. |
| `20261128000030_u3_buyer_prefs.sql` | WP22 (U3) | `t_buyer_pref` with no link to orders, hosts, emails; put/get/delete functions. |

Rules kept: additive only; RLS on, no policies; service role only (`revoke ... from public, anon, authenticated`); re-applying the full ordered set is a no-op. Retention additions (WP19, WP22): outbox rows deleted at 13 months; `t_buyer_pref` unused 12 months deleted; `customers/redact` and `shop/redact` also insert a `redact` suppression for the contact hash.
Prod rollout precondition: Vault secret `functions_base` set before 013 (otherwise jobs post to a null URL and fail harmlessly).

---

## 10. API contract additions

### 10.1 Public portal API (`api`)
| Method | Path | Change |
|---|---|---|
| GET | `/offers?pid=` | Each offer adds `mode: "coupon"\|"link"`, `discount: {type, value, minSubtotal, currency}`, `expiresAt` (current cohort or valid_till), `validityDays`, `shopUrl` (link arm only: website + `sp`). New `reason` codes are internal (`excluded`), not returned. Calls `fn_record_serves_v2`. |
| POST | `/claim` | Body adds `consentVersion` (required), `reminder: boolean`, `reminderVersion` (required when reminder). Response adds `expiresAt`, `shopUrl` (auto-apply or plain, with `sp`), `linkMode: "auto"\|"copy"`. New errors: 409 `order_unverified` (`retryAfter` seconds), 400 `consent_version_unknown`, 409 `not_available` for link-arm serves. Uses `fn_claim_offer_v2`. Rate limits unchanged. |
| POST | `/track` | New event `shop_click` (`metadata.mode: auto\|copy\|link`). |
| POST | `/unsubscribe?t=` | One-click unsubscribe (RFC 8058). 200 plain text always (no oracle); valid token inserts suppression. Rate limited 30 per IP per hour. |
| GET/POST/DELETE | `/prefs` | U3 only, flag `buyer_personalisation`: `POST {token, interests[], consentVersion}`, `GET ?token=`, `DELETE {token}`. 404 `disabled` while the flag is off. |

### 10.2 Admin API (`/api/admin/*`)
| Method | Path | Request / response | Update |
|---|---|---|---|
| POST | `/advertiser/enable` | `{acceptTerms:{version}, learningConsent:{version}\|null}` -> `{needsScopes:["write_discounts"]}` or `{ok:true}`; 400 `terms_required`, `unknown_version` | U2 |
| GET/PUT | `/advertiser/consent` | `{learning:{active, version, acceptedAt}}`; PUT `{learning:true, version}` or `{learning:false}` | U2 |
| GET | `/legal/current` | `[{doc, version, url}]` current versions to show | U2 |
| POST | `/host/terms` | `{version}` -> `{doc:"host_terms", version, acceptedAt}` (Home shows a one-time "Updated terms" card) | U2 |
| GET/PUT | `/advertiser/brand` | SCOPE fields + `discountLinkForceCopy`; response adds `discountLink:{mode, host, checkedAt}` | U2 |
| POST | `/advertiser/brand/link-check` | re-runs the probe now -> `{mode, host, checkedAt}` | U2 |
| GET | `/advertiser/guidance?category=` | `{label, rows:[{category, unit, typicalMin, typicalMax, sourceName, sourceUrl, asOf, note}], genericText}` | U2 |
| POST/PATCH | `/advertiser/offers[/:id]` | SCOPE body minus `startsAt/validTill`, plus `validityDays` (14..30), `liftTest`; response adds `cohort:{no, expiresAt, available}` | U2 |
| GET | `/advertiser/offers/:id/lift?from&to` | `{arms:{coupon:{serves, orders, revenuePerServe}, link:{...}}, diff:{ordersPer1000, ci:[lo,hi]}, revenueDiff:{perServe, ci}, status:"not_enough_data"\|"no_clear_difference"\|"result", tz:"UTC"}`; 404 when the offer is not in the test | U2 |
| GET | `/metrics?role=advertiser` | enabled; rows add `shopClicks`, `attributedOrders`, `remindersSent` | U2 |
| GET | `/advertiser/offers/:id/insights` | 403 `consent_required` without active consent | U3 |

### 10.3 Webhooks and jobs
Webhook topics and `include_fields` in 3.2. New jobs: `code_pool_refill` (10 min), `reconcile_orders` (hourly), `discount_link_probe` (daily), `email_reminders` (hourly). Lift and new metrics are SQL in the existing rollup tick.

---

## 11. Metrics (additions to SCOPE 8)

| Metric | Definition | Source |
|---|---|---|
| Shop clicks | Distinct (order, offer) pairs where the buyer opened the brand link after viewing or claiming | `t_event_log` `shop_click` |
| Auto-apply share | Shop clicks with `mode = auto` / all shop clicks | same |
| Verified claims | (SCOPE 8) now also the only claims that can hold a unique code | `verified_at` |
| Days to redeem | Median of (redemption order time - claim time) for confirmed redemptions, by claim cohort | `t_redemption` x claims |
| Expired unused | Claims whose `expires_at` passed without a confirmed redemption / claims expired in the range | claims, redemptions |
| Reminders sent | Outbox rows `sent`, by send date; also skipped by reason (diagnostic, admin only) | `t_email_outbox` |
| Redeemed after reminder | Confirmed redemptions whose order time is after the reminder was sent and before expiry / reminders sent. Labelled "after a reminder" (correlation, not proof) | outbox x redemptions |
| Unsubscribe rate | Suppressions with reason unsubscribe in range / reminders sent in range | `t_email_suppression` |
| Price-band hides | Count of `price_band` exclusions per day (log only, 1 in 10 sampled, never per order) | api log |
| Attributed orders | Confirmed advertiser orders matched to a serve by token and/or code within 30 days | `t_attributed_order` |
| Lift: incremental orders per 1,000 views | `1000 x (p_coupon - p_link)` with 95% interval | Section 7.4 |
| Lift: incremental revenue per view | `m_coupon - m_link` with 95% interval, advertiser currency | Section 7.4 |
| Learning consent rate | Advertisers with active consent / enabled advertisers (internal) | `t_legal_acceptance` |

All counts by UTC day as in SCOPE 8. Advertisers see only their own offers; hosts see per-brand numbers for brands on their store; nobody sees another merchant's lift or reminder numbers.

---

## 12. Work packages (Update 2: WP15 to WP24; Update 3 additions)

One agent each. P = can run in parallel with. Every WP: unit tests under Node 22, DB tests on a local Postgres (never Supabase), `scripts/test-all.sh` green, no em dashes in code or copy, no deploys.

### WP15 Staging and env plumbing [U2 base and U1 pre-submission; no deps; runs first, alone]
Goal: everything in `docs/v2/STAGING.md` section 4: extension endpoint table keyed by metafield `env` (fail closed on unknown), admin build env (`SHOPIFY_API_KEY`, out dir), `scripts/build-staging.sh` (portal + SPA + `vercel.json` for the staging Vercel project), `shopify.app.shoperks-dev.toml` from the template, npm scripts that always pass `--config`, `scripts/guard-prod.sh`, migration 013, admin writes `env` from `SHOPERKS_ENV`.
Acceptance: extension tests: no `env` key uses prod endpoints, `env:"staging"` uses staging, `env:"other"` renders nothing for buyers; `build-staging.sh` output contains zero occurrences of `uaokecumrzewyrtxzxov` and of the prod client id (test greps it); `guard-prod.sh` exits non-zero for any command line containing the prod ref unless `SHOPERKS_I_MEAN_PROD=1`; the prod build output is byte-identical to before except the extension env table; 013 applies and re-applies cleanly.

### WP16 Real-store verification [manual on the staging stores; depends WP15 and the staging resources; P with WP8, WP9, WP17, WP23]
Goal: run the checklists in `docs/v2/STAGING.md` section 6 (U1 H2 items first, then the U2 spikes) and record evidence in `docs/v2/SPIKES.md`.
Acceptance: every checklist line has yes/no plus evidence (screenshot path or GraphQL output). U1 H2 lines done before U1 is submitted. U2 spikes U2-1 to U2-8 answered before WP10, WP18, WP21 are marked done.

### WP8 Advertiser brand, offers, terms and learning consent [U2; depends WP15; P with WP9, WP17, WP23]
Goal: Section 3.3; migration 014; `/advertiser/enable|brand|consent|offers*|guidance`, `/legal/current`, `/host/terms`; screens per UX 4.3, 4.4 plus terms and consent checkboxes; optional scope request.
Acceptance: SCOPE WP8 criteria plus 3.3 bullets; consent and terms rows carry version, user id, time; guidance endpoint returns the label and only rows with a source.

### WP9 Discount cohorts and code pools [U2; depends WP15; P with WP8, WP17]
Goal: Section 3.4; migration 015; Shopify discount and bulk code calls (cost-aware client from `_shared/shopify.ts`); refill, close and void; `code_pool_refill` job.
Acceptance: SCOPE WP9 criteria plus 3.4 bullets; mocked GraphQL tests for create, bulk add, poll, delete, throttle back-off; on the staging advertiser store (WP16) a code works once and is refused the second time, and expires at the cohort end.

### WP10 Order webhooks, verified claims, redemptions, token attribution [U2; depends WP9 (codes), WP15; P with WP17, WP18]
Goal: Section 3.5; toml topics; `landing_site` scrub; host verification incl. JIT lookup; redemption matching; `t_attributed_order` writes (migration 016 schema); reconcile job.
Acceptance: SCOPE WP10 criteria plus 3.5 bullets.

### WP17 Targeting layer 1 [U2; depends WP15; P with WP8, WP9, WP10]
Goal: Section 4; migration 019; `selection.ts` changes (new reasons, factors, per-brand redeem term hook, `canVerifyOrders`, 14-day rule); `/host/brands` stays in agreement.
Acceptance: SCOPE 7.1 cases 1 to 16 still pass (case 9 updated to the 14-day rule); new cases 17 to 33 automated (unit + DB); flags off restore U1 ranking order on the U1 fixtures.

### WP18 Portal v2: auto-apply links, expiry, consent v2 [U2; depends WP8 (014 brand link fields), WP17 (offer shape); P with WP10]
Goal: Section 5.1 and 5.3 and the consent texts of 5.2; migration 017; `/claim` v2 handler; `jobs/discount_link_probe`; `rewards.html` (cards with discount and expiry, claim form with two checkboxes, "Confirming your order" retry state, copy button, link-arm card, `shop_click` tracking); `unsubscribe.html`.
Acceptance: 5.1 acceptance; portal jsdom tests for every new state; consent version sent and stored; reminder box unticked by default; no em dashes; retry state stops after 5 tries.

### WP19 Expiry reminder emails [U2; depends WP18 (consent fields), WP10 (redeemed status); P with WP11, WP21]
Goal: Section 5.2; migration 018; `_shared/email.ts` (Resend, SES, Mock); `jobs/email_reminders`; `/unsubscribe`; templates (text + HTML).
Acceptance: mock-sender tests: exactly one email per consenting claim even when the job runs twice concurrently; each skip reason produces no send; daily cap respected; unsubscribe token tamper returns 200 without effect; one-click headers present; staging sends only to `EMAIL_ALLOWLIST`.

### WP20 Consent-gated performance term [U2; depends WP8 (consent), WP17 (score refactor); P with WP18, WP19]
Goal: Section 6.1 U2 part: `learningConsent` in the context, `redeemTerm` rule, Settings toggle, revoke path.
Acceptance: test cases 28 to 30; revoking consent changes the next `/offers` ranking; no code path reads another brand's redemption counts to score a brand (unit test with a spy context).

### WP21 Coupon lift test [U2; depends WP10 (attribution), WP17 (selection), WP18 (link card); P with WP11, WP19]
Goal: Section 7.3 and 7.4: arm assignment and reuse, link-arm serving and claim refusal, `fn_lift_counts` use, stats module `api/lib/lift.ts`, `/advertiser/offers/:id/lift`, report UI on the offer page.
Acceptance: 7.4 tests; flag off = every serve `coupon`; report states and wording per 7.4.

### WP11 Advertiser analytics [U2; depends WP10, WP6 (U1 rollup); P with WP19, WP21]
Goal: Section 3.6 and the new metrics in Section 11 (rollup columns, `/metrics?role=advertiser`, advertiser Home and offer pages).
Acceptance: SCOPE WP11 criteria; fixture with known events yields exact numbers for every Section 11 metric; host and advertiser totals agree on shared fixtures.

### WP23 U2 compliance texts, listing and review package [U2, docs; P with all]
Goal: draft Advertiser Terms (incl. learning consent clause), host terms update (customer-contact clause), privacy policy diff (reminders, provider as sub-processor, tokens, retention), buyer consent texts (5.2) with versions and SHA-256, scope justifications (3.2), PCD Level 1 answers, review notes (two stores, steps), screencast script. Marks L1 to L5 for the lawyer.
Acceptance: every text has a version and hash ready for `t_legal_doc`; no pricing outside the pricing section; nothing describes a feature not in U2.

### WP24 U2 integration, independent review, rollout doc [U2; depends all U2 WPs]
Goal: merge to `v2/integration`, full suite, independent review like REVIEW_U1, `docs/v2/ROLLOUT_U2.md` (Vault `functions_base` first, migrations 013 to 019, functions, Vercel, app deploy with new scopes, re-add the block per CLAUDE.md lesson 2, flags turned on one by one).
Acceptance: review verdict recorded; every U2 checklist line in STAGING.md section 6 passed on staging.

### Update 3 work packages
- WP12 Billing, WP13 Host payouts: unchanged from SCOPE 10, blocked on pricing.
- WP22 Buyer personalisation: Section 6.2, draft 030, flag off, launch blocked on legal review L4.
- WP25 Offer insights for consenting advertisers: Section 6.1 U3 part; blocked on L3 and on volume (at least 30 claims per offer).

### Dependencies and parallelism
```
WP15 ──┬── WP16 (manual, real stores; gates "done" for WP9, WP10, WP18, WP21)
       ├── WP8 ──┬── WP18 ──┬── WP19
       │         │          └── WP21
       │         └── WP20
       ├── WP9 ─── WP10 ──┬── WP11
       │                  ├── WP19
       │                  └── WP21
       ├── WP17 ──┬── WP18
       │          ├── WP20
       │          └── WP21
       └── WP23 (docs, any time)
all ── WP24
```
Waves: (0) WP15 alone. (1) WP16, WP8, WP9, WP17, WP23 in parallel. (2) WP10, WP18, WP20 in parallel. (3) WP11, WP19, WP21 in parallel. (4) WP24.
Migration file ownership prevents merge conflicts: 013 WP15, 014 WP8, 015 WP9, 016 WP10, 017 WP18, 018 WP19, 019 WP17 (reads the others' tables; written against these drafts).

---

## 13. Open questions for the founder (short)
1. DECIDED by lead (2026-11-28): default `validityDays` 21 (buyer gets 21 to 28 days).
2. DECIDED by lead (2026-11-28): lift test on by default for every new offer at 5 percent; advertisers can turn it off.
3. OK to send reminder emails from `mail.shoperks.in` via Resend, and to pay for a lawyer review of L1 to L5 before U2 submission?
4. Pricing (fee per redemption, host reward): still needed for Update 3 only.

## 14. Unverified here, assigned to WP16 (not founder decisions)
- U2-1: Thank You `orderConfirmation.order.id` equals the webhook order `id` (also U1 H2 item 2).
- U2-2: orders webhooks with `include_fields` (incl. `landing_site`) deliver on dev stores before PCD approval; whether `landing_site` keeps the `redirect` query of a `/discount/` link (else use `customerJourneySummary`).
- U2-3: `/discount/CODE?redirect=%2F%3Fsp%3Dtoken` applies a single-use app-created code at checkout and lands on `/?sp=token`, on the Online Store with a custom domain.
- U2-4: discount probe behaviour on a store without the Online Store channel or behind a headless front end (expected: no 3xx to `/`, so `copy`).
- U2-5: `shopify.scopes.request` for optional `write_discounts` (U1 spike 4) and the admin prompt for the new required `read_orders` on an existing install.
- U2-6: one Shopify code discount per cohort: `endsAt` on the discount applies to every redeem code added by `discountRedeemCodeBulkAdd`; `discountCodeRedeemCodeBulkDelete` removes unassigned codes.
- U2-7: JIT `order(id:)` lookup on the host store with an expiring offline token, within 2 s.
- U2-8: App-owned metafield with an extra `env` key is read by the extension unchanged (`appMetafields` value is the full JSON).
