# CHANGES: WP9 (discount cohorts, code pools) and WP10 (order webhooks, verified claims, redemptions, attribution)

Branch `v2/wp9-10` (from `v2/integration`). Nothing deployed, no Shopify call, no Supabase write. Spec: `SCOPE_U2.md` 3.4, 3.5;
`SCOPE.md` 7.3, 7.4; review M5. Lead decision applied: default `validity_days` 21.

## Migrations (final, in `supabase/migrations/`)

| File | Contents |
|---|---|
| `20261128000015_u2_discount_cohorts.sql` | `t_discount_cohort`; `cohort_id`, `shopify_code_gid`, `shopify_deleted_at` on codes; `expires_at` on claims; `validity_days` default 21 (also flips `t_targeting_config.validity.default_validity_days` 14 -> 21 when still 14); `t_job_lease`; `fn_claim_offer` redefined (pop only from the CURRENT cohort, store and return the buyer's own expiry); `fn_claim_reveal` returns that expiry; pool RPCs (`fn_cohorts_to_open`, `fn_cohort_open`, `fn_cohorts_creating`, `fn_cohort_initial_code`, `fn_cohort_live`, `fn_cohort_void`, `fn_cohort_refill_plan`, `fn_code_import_*`, `fn_cohort_tick`, `fn_void_stale_codes`, `fn_void_codes_to_delete`, `fn_code_gids_set`, `fn_void_codes_deleted`, `fn_job_lease/release`); cron `code_pool_refill`, `reconcile_orders`, `discount_link_probe` (WP18 job). |
| `20261128000016_u2_attribution_lift.sql` | Draft 016 unchanged (serve tokens, arms, `fn_record_serves_v2`, `t_attributed_order`, `fn_lift_counts`, metrics columns, `shop_click`) plus: `refunded_amount/reverse_reason/confirmed_at/reversed_at` on `t_attributed_order`; `t_order_refund` (one row per refund id); `t_reconcile_state`; `fn_order_apply`, `fn_refund_apply`, `fn_order_status`, `fn_status_forward`, `fn_shop_has_scope`, `fn_host_order_verified`, `fn_reconcile_shops`, `fn_reconcile_done`. |

**Numbering:** 014 is WP8's (built in parallel, not in this branch). The gap is deliberate so the merged order is 014, 015, 016.
015 repeats the one 014 column it needs (`t_partner_deal.validity_days`, `add column if not exists`) and sets its default to 21,
so it works with or without 014 and overrides 014's draft default of 14. Both files apply and re-apply cleanly on 001..013.

## Code

- `_shared/shopify.ts`: `ShopifyClient` (cost bucket from `extensions.cost.throttleStatus`, pre-wait, THROTTLED/429 retries,
  5xx/network retried only for idempotent requests, `unknownOutcome` flag, timeouts, MAX_COST_EXCEEDED not retried).
  `shopifyGraphql()` keeps its U1 signature.
- `_shared/discounts.ts`: code generation, `DiscountCodeBasicInput` per cohort, create, find by code, bulk add, poll, bulk
  delete by id, list codes. API shapes checked on shopify.dev 2026-10 (links in the file header). `customerSelection` is
  deprecated, `context: {all: ALL}` is used.
- `jobs/code_pool.ts` (`code_pool_refill`), `jobs/reconcile.ts` (`reconcile_orders`), `_shared/orders.ts` (scrub, `extractSp`,
  normalisation, JIT lookup, reconcile reader), `api/lib/verify.ts` (unique-code gate with JIT lookup).

## Shared files touched (minimal)

| File | Change |
|---|---|
| `supabase/functions/api/lib/handlers.ts` | `/claim`: 4 lines calling `uniqueCodeGate` after the host claim cap; `RequestMeta.orderLookup`. |
| `supabase/functions/api/index.ts` | wires `orderLookup` (TokenService + `lookupHostOrder`, 2 s, no retries) when `TOKEN_ENC_KEY` is set. |
| `supabase/functions/webhooks/handler.ts` | one call to `scrubWebhookBody(topic, body)` before `webhookReceive`. |
| `supabase/functions/_shared/webhook_process.ts` | order and refund topics delegate to `processOrderTopic`. |
| `supabase/functions/jobs/handler.ts` | two JOBS entries, `shopClientFactory`, optional `fetch/sleep` in `JobsDeps`. |
| `shopify-app/shopify.app.shoperks.toml` | U2 order webhook profile added **commented out** (v1 is in review; activating needs `read_orders`). The dev toml already had it. |
| `supabase/tests/db/migrations.test.ts`, `env_migration.test.ts` | no longer pin the file count / last file. |
| `supabase/tests/db/webhooks_jobs.test.ts` | order topics are now processed (unknown topics still ignored). |
| `supabase/functions/api/test/review_fixes.db.test.mjs` | unique-code fixture now has a verified host order (M5). |

Not touched: `api/lib/selection.ts` (WP17), admin route table, drafts 014, 017 to 019.

## Behaviour notes for the next builders

- **WP18 (claim v2, 017):** `fn_claim_offer_v2` can keep calling `fn_void_stale_codes` then `fn_claim_offer`; 015's `fn_claim_offer`
  already takes codes only from the current cohort and sets `t_coupon_allocation.expires_at`. When `/claim` switches to v2, keep the
  `uniqueCodeGate` call before it (JIT lookup, `order_unverified` + `retryAfter: 4`, `not_available` when the host lacks `read_orders`).
- **WP17 (019):** `fn_current_cohort(deal)` gives `validTill` (= `code_expires_at`) and stock (`status='available'` in that cohort).
  Until 019 lands, `fn_host_context` counts available codes of all cohorts of a deal.
- **WP21:** `t_attributed_order` rows come from `fn_order_apply` (token, token_and_code, code), statuses forward-only, `refunded_amount`
  kept; `/offers` must call `fn_record_serves_v2` so serves carry `ref_token`.
- **WP11:** `t_redemption` writes a `redemption` event once per new redemption; `t_attributed_order.status = 'confirmed'` for metrics.
- **WP19:** "redeemed" = `t_issued_code.status = 'redeemed'` or `t_coupon_allocation.status in ('redeemed','reversed')`.
- A cohort whose Shopify discount was deleted by the merchant is retired (`void`) and a new cohort opens on the next run.
- Codes whose bulk-add answer was lost are recovered by listing the discount's codes; any that Shopify creates later stay unissued.

## Needs a real store (WP16)

U2-1 (Thank You order id == webhook id, the pid formula), U2-2 (orders webhooks with `include_fields` on dev stores; `landing_site`
keeps the `redirect` query), U2-6 (cohort `endsAt` applies to bulk-added codes; single use; bulk delete by id), U2-7 (JIT `order(id:)`
within 2 s with an expiring offline token), plus: `discountRedeemCodeBulkCreation.codes` paging, `codeDiscountNodeByCode` finds a
code of a multi-code discount, real `extensions.cost` numbers for the estimates in `discounts.ts`.
