# WP20 (consent-gated performance term) and WP21 (coupon lift test): shared files and contracts

Branch `v2/wp20-21` (from `v2/integration` after wave 2). Spec: `docs/v2/SCOPE_U2.md` 4.4, 6.1 (U2 part), 7.3, 7.4,
10.2, with the lead decision "lift test on by default for new offers at 5 percent; advertisers can turn it off".
What is computed and why it is within Shopify's API Terms: `docs/v2/TARGETING.md` sections 7 and 8.
Nothing deployed; no Shopify, email, Supabase or Vercel call.

## 1. Files

| File | Owner | Change |
|---|---|---|
| `supabase/functions/api/lib/selection.ts` | WP20/21 | `redeemTerm()` body (consent-gated `(redemptions90d + 1) / (claims90d + 4)`, `REDEEM_PRIOR`); flag `lift_test` in `Targeting.flags.liftTest` (default false); lift arms: `liftBucket`, `liftControlBp`, `assignArm`, `storedArm`, `armFor`; `selectOffers` sets `mode` per offer (stored arm wins); `isDealClaimable` refuses a link-arm deal (`lift_link`). |
| `supabase/functions/api/lib/lift.ts` | WP21 (new) | Report statistics: `wilson`, `newcombe`, `revenueMoments`, `revenueDiff`, `liftReport`, `armCounts`, `liftConfigFrom`, wording. |
| `supabase/functions/api/lib/handlers.ts` | **shared** | `handleOffers` passes `p_arms = offers.map(o => o.mode)` to `fn_record_serves_v2` and calls new `applyServeArms(offers, rows)`: the arm SQL returns wins; `link` -> `mode:"link"`, `shopUrl` = brand website + `sp` (`withSp` from `_shared/links.ts`). Import line gains `OfferOut`, `withSp`. The existing link-arm guard in `handleClaim` is unchanged. |
| `supabase/functions/admin/lift.ts` | WP21 (new) | `GET /advertiser/offers/:id/lift` (`liftRoute`, `liftRoutes`). |
| `supabase/functions/admin/handler.ts` | **shared** | One import and `...liftRoutes` in `routes` (after `advertiserRoutes`). `admin/advertiser.ts` is NOT touched. |
| `supabase/migrations/20261128000021_u2_lift_report.sql` (renumbered from 020 at integration) | WP21 (new) | `fn_advertiser_lift(shop, deal, from, to)`: owner check (`brand.shop_id`), `not_in_test`, per-arm counts from `fn_lift_counts` (016), `t_targeting_config.lift`, `fn_flag('lift_test')`. service_role only. **Number 020**: if WP11 also adds a 020, the integrator renumbers one of them (the migrations test requires +1 with no gap or duplicate). |
| `supabase/functions/api/test/targeting.test.mjs` | **shared** (WP17 file) | The WP17 no-op test "28/29" and the `test.todo('28 (WP20)')` are replaced by cases 28, 29, the redeem-term bounds, a spy test (no stats read of another brand; non-consenting brands' redemption counts never read) and "learning never overrides a hide". Case 30/31 tie checks now allow float rounding (`< 1e-12`): they compared `score / rotation` exactly, which depends on deal ids. |
| `supabase/functions/api/test/lift.test.mjs`, `lift_learning.db.test.mjs` | WP20/21 (new) | Section 3. |
| `admin-app/src/ui/LiftReport.tsx` | WP21 (new) | Self-contained "What your coupon adds" card (loads `/lift`, hidden on 404 `not_in_test`, renders the server's words). |
| `admin-app/src/screens/OfferForm.tsx` | **shared** | Import + `{offer && <LiftReport offerId={offer.id} />}` right after the "Measure what your coupon adds" card. **WP11 slot:** WP11 was adding a slot for this report on the offer page in parallel; it was not on `v2/integration` when this branch started, so the card is self-contained here. On merge, move the one line into WP11's slot (no other change needed). |
| `admin-app/src/api/advertiser/{types,http,mock}.ts` | shared (WP8 files) | `LiftReport`/`LiftArm` types, `AdvertiserApi.lift(id)`, HTTP client, mock fixtures (`?mock=adv`: offer 101 result, 103 not enough data, 102 not in the test). |
| `admin-app/src/ui/LearningCard.tsx` | shared (WP8 file) | "What we use" disclosure under the switch. The consent words (`lib/legal.ts`) are unchanged. |
| `admin-app/check.mjs` | shared | Screens `u2/69-offer-lift-result`, `u2/70-offer-lift-not-enough`. |
| `supabase/tests/db/admin_advertiser.test.ts` | **shared** (WP8 test) | Function count for `fn_advertiser_%`/`fn_legal_%` is 19 (adds `fn_advertiser_lift`); same anon/service_role check. |
| `portal-site/app/` | build output | Rebuilt from `admin-app`. |
| `docs/v2/TARGETING.md` | shared (WP17 doc) | Formula line, `lift_test` flag, `lift` config rows, sections 7 (WP20) and 8 (WP21). |

## 2. Contracts

`GET /offers` (no shape change, `docs/v2/CHANGES_wp17.md` section 2): `mode` is now `"link"` for a lift-test control
serve, with `shopUrl` = brand website + `sp=<16 hex>`; `"coupon"` offers have no `shopUrl`. The portal (WP18
`linkCard`) already renders it. `/claim` on a link serve: 409 `not_available` (also when the claim comes before any
`/offers`, because the assignment is deterministic).

`GET /api/admin/advertiser/offers/:id/lift?from=YYYY-MM-DD&to=YYYY-MM-DD` (UTC days; default from the offer's
creation to today, at most 400 days):
```
200 { offerId, inTest, running (inTest and flag on), controlShare (0.05), currency, from, to, tz: "UTC",
      status: "not_enough_data" | "no_clear_difference" | "result",
      arms: { coupon: {serves, orders, orderRate, ordersPer1000, ci, revenuePerServe, ordersAny, claims}, link: {...} },
      diff: {ordersPer1000, ci:[lo,hi]} | null,          null while not_enough_data
      revenueDiff: {perServe, ci:[lo,hi], clear} | null,  null while not_enough_data
      relativeLift: number | null,                        only for "result" with >= 10 link-arm orders
      warnings: ["min_serves_per_arm" | "min_orders_total" | "min_orders_control"], headline, message, limits[], minimums }
404 offer_not_found (not this shop's offer) | not_in_test (lift_test off and no link-arm serve ever)
400 invalid_range
```
SCOPE_U2 10.2 lists `arms.*.revenuePerServe`, `diff`, `revenueDiff`, `status`, `tz`: all present; the rest is additive.
Deviation, on purpose: `diff` and `revenueDiff` are null below the minimum sample so no screen can show a premature
number. Minimum serves are checked for both arms (the coupon arm is always larger in practice).

## 3. Tests (all local)

- `lift.test.mjs` (16): FNV test vectors; arm determinism; 5% within 0.3 points over 100,000 synthetic pids for three
  deals (and 20% at 2000 bp); independence across offers of one order; flag off / not in test / 0 bp = coupon; stored
  arm reused after the share and the flag change; link arm never claimable; `applyServeArms`; Wilson and Newcombe
  against Newcombe (1998) Tables I and II (8 published pairs); Welch revenue interval against a direct per-serve
  computation; warning thresholds; "No clear difference yet"; result wording and relative-lift gating; no em dash.
- `targeting.test.mjs`: cases 28, 29 (now WP20), bounds, spy test, hides always win.
- `lift_learning.db.test.mjs` (14): learningConsent from each brand's own shop only (legacy brand never); consent on
  orders by own results, revoke through `fn_advertiser_consent_set` back to neutral on the very next `/offers`;
  another brand's data or consent never moves a brand's score; flag off; competitor rule and blocks win; stored arms
  equal the deterministic assignment, link serves carry the stored token; case 33 (same pid twice identical); link
  claim refused before and after `/offers`; stored arm reused after share change and flag off; new serves coupon with
  the flag off; a token used on another brand's store is not attributed; report ownership, `not_in_test`, counts
  (refunded excluded, code-only secondary), thresholds from config, Newcombe result.

## 4. Notes for WP11, WP24

- WP11: `t_daily_metrics.redemptions` feeds `stats.redemptions90d` (via `fn_host_context`, 011). If the rollup
  changes how redemptions are counted, the learning term follows; it must stay per deal.
- WP24 rollout: turn on `lift_test` only after WP16 confirms `landing_site` keeps `sp` (U2-2, U2-3). Turning it off
  later keeps stored link arms (claims on them stay refused) and serves every new order the coupon.
- Possible hardening (not done, would change WP17's 019): read consent with the grant check
  `fn_legal_active(shop, 'advertiser_learning_consent', 'advertiser_learning')` so only a text version whose
  `grants` include `advertiser_learning` counts (the current 2026-12-01 text has it).
- LEGAL REVIEW L1/L5 (SCOPE_U2 8): the wording in TARGETING.md section 7 is written for the lawyer.
