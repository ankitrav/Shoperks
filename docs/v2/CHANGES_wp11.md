# WP11 Advertiser analytics (Update 2, wave 3)

Branch `v2/wp11` (from `v2/integration`). Nothing deployed; no Shopify, email, Supabase or Vercel call.
Spec: SCOPE_U2 3.6 and 11, SCOPE 8 and WP11, UX 4.1.

## What was built

- **Migration 020** `supabase/migrations/20261128000020_u2_advertiser_analytics.sql`
  - `t_daily_metrics` gains `shop_clicks_auto`, `expired_claims`, `expired_unused`, `redeemed_after_reminder`
    (016's `shop_clicks`, `attributed_orders`, `reminders_sent` are now filled).
  - `fn_refresh_daily_metrics` (replaces 010) fills every U2 column. It still does delete + insert per day, so it counts each fact exactly once:
    shop clicks = the first `shop_click` per (order, offer) pair that was really served (`/track` noise is ignored);
    attributed orders = confirmed `t_attributed_order` rows by order day, credited to the serve's host;
    reminders = sent outbox rows by send day; used after a reminder = confirmed redemption after the send and before expiry,
    on the send day; expired = claims whose `expires_at` (else deal `valid_till`) has passed, by expiry day.
  - `fn_metrics_rollup_tick` (replaces 010) also re-rolls the days that late facts touch: attributed orders that change
    (`updated_at`), reminders sent, redemption changes (they move the order day, the reminder send day and the expiry day),
    codes that expired since the last tick, and new shop clicks.
  - `fn_metrics_rows_v2(role, shop, from, to, groupBy, dealId)`. 010's `fn_metrics_rows` is kept but no longer called,
    because its return type cannot change in place (re-applying 010 would fail).
    `groupBy=host_category` is for advertisers only. Each host counts under its first category. A category with fewer
    than 3 stores goes to `_other` ("Other stores", always last). If `_other` then holds only 1 or 2 stores, everything
    is merged into one row. The key is `_other` because the taxonomy already has a real `other` code.
  - `fn_redeem_days` (median days from claim to use, by claim-date cohort, advertiser only) and
    `fn_metrics_advertiser_on` (the 403 gate: `is_advertiser` and `advertiser_enabled_at`, not uninstalled).
  - `fn_internal_metrics(from, to)`: founder-only figures in the SQL editor (reminders sent and skipped by reason,
    unsubscribe rate, auto-apply share, redeemed-after-reminder rate, learning consent rate). Price-band hides are an
    api log line, not a table, so they are not here.
- **`/metrics?role=advertiser`** now works (`api/lib/metrics.ts`). It answers 403 `advertiser_not_enabled` until
  Publish offers is on. New query parameter `dealId`.
  - Shared numbers (the same rows, so host and advertiser agree): serves, claims, verifiedClaims, redemptions,
    reversals, redeemedGmv, shopClicks, autoApplyShare, attributedOrders.
  - Advertiser only (null for hosts): remindersSent, redeemedAfterReminder(+Rate), expiredClaims, expiredUnused(+Rate),
    daysToRedeem. Reminder numbers belong to the advertiser's code (SCOPE_U2 11: nobody sees another merchant's reminder numbers).
  - Host only (null for advertisers): impressions, clicks, clickRate, hostEarnings.
- **admin-app**
  - Home has a view switch ("On my store" / "My offers on other shops"), shown only when Publish offers is on.
    Merchants who never finished Show offers setup land on the offers view.
  - `screens/AdvertiserHome.tsx`: 6 tiles, claims per day, top offers, kinds of shops.
  - `screens/OfferResults.tsx` (route `/my-offers/results`, opened by a "Results" button in My offers): the buyer
    expiry rule, this week's codes, the tiles, an "After the claim" card, kinds of shops, and the lift slot.
  - Each page has empty, loading (skeleton, "Still loading" after 4 s) and error (last data kept, "Try again") states.
  - Mock scenarios `adv-error` and `adv-slow`. JS is 31.2 KB gzip.

## Lift report slot (for WP21)

`admin-app/src/ui/LiftReportSlot.tsx`: `export function LiftReportSlot(props: { offer: Offer; from: string; to: string; currency: string | null })`.
It is rendered at the bottom of OfferResults inside `<div id="lift-report" data-slot="lift-report">` and renders
nothing when `offer.liftTest` is false. WP21 replaces only the body (expected call: `GET /advertiser/offers/:id/lift?from&to`).
check.mjs asserts the slot is absent for an offer that is not in the test.

## Shared files touched (minimal)

| File | Change |
|---|---|
| `supabase/functions/admin/host.ts` | `GET /metrics` no longer refuses `role=advertiser` itself (getMetrics gates it) |
| `supabase/functions/api/lib/metrics.ts` | U2 fields, `dealId`, `host_category`, calls `fn_metrics_rows_v2` and `fn_redeem_days` |
| `supabase/functions/api/test/metrics.db.test.mjs`, `metrics.test.mjs` | new fields in the exact totals; the advertiser fixture is enabled; the 403 case |
| `admin-app/src/api/types.ts`, `api/http.ts`, `api/mock.ts`, `api/advertiser/mock.ts` | metrics types and `dealId`; advertiser mock numbers; scenarios `adv-error`, `adv-slow` |
| `admin-app/src/screens/Home.tsx` | wrapper with the view switch (the host view is unchanged) |
| `admin-app/src/screens/MyOffers.tsx` | `openResults` and a "Results" button per offer |
| `admin-app/src/app.tsx`, `lib/router.ts`, `styles.css` | route `/my-offers/results`; a few CSS rules |
| `admin-app/check.mjs`, `e2e/flows.mjs` | 8 screens (x2 viewports) and 1 flow added |
| `portal-site/app` | rebuilt |

Not touched: `selection.ts` and the lift code.

## Tests

- `api/test/advertiser_metrics.db.test.mjs` (15 tests):
  - exact numbers for every metric (totals, by offer, by UTC day, one offer);
  - for every shared metric, the sum of host views equals the advertiser view, per brand and per offer;
  - another advertiser's offer stays invisible;
  - privacy: no host name, domain or id in any advertiser grouping; small category groups are merged;
  - access: 403 / 400 cases;
  - refreshing twice gives identical rows; the tick picks up late confirmations and reversals on old days;
  - founder diagnostics.
- `tests/db/admin_metrics_advertiser.test.ts` (2): the real admin handler.
- `metrics.test.mjs` (+2 unit tests).
- e2e flow 18 (real handlers): shop click, rollup, advertiser numbers with no host name, Home view, results page.
