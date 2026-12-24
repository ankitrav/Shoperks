# Update 3 plan: brands pay 5% per coupon order

Status: plan, 2026-12-12. Nothing built. Build while U1 + U2 is in App Review; submit U3 the day U1 + U2 is approved. Never use the em dash character in this file.

## 1. Goal and the decided price

- Brand (advertiser) pays **5% of each order made with its Shoperks coupon**: order value after discount, excluding GST and shipping (MESSAGE_SOURCES.md, decided 2026-12-03 at 7%, lowered to 5% on 2026-12-24).
- Host stores (showing coupons) pay nothing, ever. No host payouts in U3 (Rules Watch: no host payouts until Q4 is answered). Migration 005's payout tables stay unused.
- Revenue starts with the first verified coupon order after U3 is approved and the brand has approved its Shopify charge.
- Break-even on current tools (Supabase Pro + Vercel Pro, about USD 45 a month): about 50 coupon orders a month at an average order of INR 1,500.

## 2. Which Shopify billing mechanism

Two options. **Recommendation: B (Billing API usage subscription).**

| | A. Shopify App Pricing usage meter | B. Billing API: `appSubscriptionCreate` + `appUsageRecordCreate` |
| --- | --- | --- |
| Shopify's stance | Preferred for public apps | Still supported "for existing apps and outlier pricing models Shopify App Pricing doesn't cover" |
| Fits "5% of order value" | Meters are fixed, graduated or volume price per unit; percentage of sales is not listed. Would need a meter per currency unit of sales (awkward) | Yes: each usage record carries its own price (5% of that order) |
| Spend cap | None ("usage caps aren't supported"); we would enforce our own | Built in: `cappedAmount` per 30-day cycle, approved by the merchant; Shopify refuses records over the cap |
| How events are reported | App Events API, whose terms (2026-10-29) bar marketing, advertising or profiling use of event data (Rules Watch C3). Risky for an offer network | Admin GraphQL mutation with `idempotencyKey`; no App Events terms |
| Reversals | Negative events allowed | **To verify in the spike**: assume records cannot be negative, so charge only after the hold window (section 4) |

Spike (day 1): on the staging app and dev store, create a USD usage subscription with a small cap, post two usage records, confirm the cap error, confirm idempotency, and check whether a refund can be expressed (negative record or app credit). If B fails, fall back to A with our own cap and send a Partner Support question on App Events terms first.

## 3. What the brand sees

1. Turning on "Publish offers" (or the first time after U3 ships, for brands already publishing) shows a Shoperks screen: "You pay 5% of each order made with a Shoperks coupon. Set your monthly limit." Default limit USD 50, editable.
2. Shoperks calls `appSubscriptionCreate` (name "Shoperks pay per order", `appUsagePricingDetails.cappedAmount` = the limit, `terms` = "5% of each order made with a Shoperks coupon, after discount, excluding taxes and shipping. Charged 14 days after the order."). Merchant approves on Shopify's page. No offers are served until approved.
3. Offers page and a new "Billing" card: month-to-date charges, pending charges, limit, link to change it (a new subscription with the new cap replaces the old one).
4. When month-to-date plus pending reaches 90% of the cap: banner and email to the store; at 100%: offers stop being served until the next cycle or a higher cap.

## 4. Money flow

- Source rows: `t_redemption` (a Shoperks code used on the brand's store). Link-only orders (`t_attributed_order` arm `link`) are **not** charged: the price is "orders made with its coupon".
- Charge base = `order_total - refunded_amount` at charge time, converted from the order currency to USD at that day's rate (rate and source stored on the row). Order totals from the webhook already exclude shipping and tax only if we read `subtotal` after discounts: **check field choice in the spike** (current `include_fields` keeps totals; add `current_subtotal_price` if needed, no PII).
- Hold: charge 14 days after the order. Cancelled or fully refunded before then: never charged. Partial refund before then: charge on the net. Refunds after the charge: not adjusted in U3 (say so in the terms), unless the spike shows a clean credit path.
- Ledger: one `advertiser_charge` row per redemption in `t_ledger_entry` (status `pending` until `available_at` = order time + 14 days), one `t_billing_event` per charge with `idempotency_key = red:<redemption_id>`.
- Job `jobs/billing_send` (hourly): picks ledger rows past the hold, recomputes the net, skips reversed ones, calls `appUsageRecordCreate`, stores the Shopify record id. Cap errors mark the row `rejected` and pause the brand's offers.

## 5. Build list (estimate about 5 working days plus the spike)

1. Spike as in section 2 (1 day).
2. Migration 023: billing fields (`t_shop_install.billing_subscription_id`, `billing_line_item_id`, `billing_status`, `cap_usd`), charge rate snapshot on ledger rows; reuse 005 tables.
3. Admin: billing onboarding screen, Billing card, cap change, banners (UI + tests).
4. API: create subscription, handle return URL, `app_subscriptions/update` webhook (approved, cancelled, frozen), stop serving when not active.
5. Jobs: ledger writer on redemption confirm, `billing_send`, cap pause, monthly reset.
6. Feature flag `paid_pricing` (off), so the code can deploy before approval.
7. Texts: Advertiser Terms new version (price, hold, cap, refunds after charge, taxes), Merchant Terms 3.1 unchanged for hosts; lawyer review before publishing (LEGAL_REVIEW, new "P" items below). New version must be accepted in-app before any charge.
8. Listing: pricing section "Free to show offers. Brands pay 5% of each order made with their coupon." Website and MESSAGE_SOURCES.md updated the same day.
9. Screencast segment for the reviewer: approve charge, coupon order, charge appears after hold (use a test-mode subscription).

## 6. Questions for the lawyer and an accountant (add to the brief as P items)

- P1 Advertiser Terms paid clauses: liability cap, refunds after a charge, disputes about attribution, governing law.
- P2 GST: Shopify bills the merchant and pays Shoperks. Is this an export of services (zero-rated) or does Shoperks owe GST on Indian brands' charges? Invoices? (accountant)
- P3 Notice to existing free brands: 30 days in-app notice, or grandfathering?
- P4 Is "charged 14 days after the order, no adjustment for later refunds" fair and enforceable?

## 7. Review risks

- App Store 1.2: all charges through Shopify. Met by design; never invoice outside Shopify.
- Pricing must appear only in the listing's pricing section and match the app exactly.
- Reviewer must be able to test billing: test-mode subscription on Store B, explained in the review notes.
- 5.6.3 (ads) risk rises once brands pay per order: keep "partner offers" wording, merchant controls first in the screencast.

## 8. Decisions for the founder

1. Option B (Billing API) as recommended? 
2. Hold period 14 days (shorter = cash sooner, more refund exposure)?
3. Default monthly cap USD 50?
4. Existing free brands: 30 days' notice, or a founding-brand rate (for example 5% for 3 months)?

Sources: Shopify usage subscriptions https://shopify.dev/docs/apps/launch/billing/manual-pricing/subscription-billing/create-usage-based-subscriptions ; appUsageRecordCreate https://shopify.dev/docs/api/admin-graphql/latest/mutations/appUsageRecordCreate ; Shopify App Pricing https://shopify.dev/docs/apps/launch/billing/shopify-app-pricing ; revenue share (0% on first USD 1M lifetime, 15% above) https://shopify.dev/docs/apps/launch/distribution/revenue-share ; existing design docs/v2/SCOPE.md 4.5 and migration 005.
