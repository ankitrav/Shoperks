# WP17 changes (targeting layer 1): shared files and contracts

Branch `v2/wp17` (from `v2/integration`). Spec: `docs/v2/SCOPE_U2.md` section 4. Founder guide: `docs/v2/TARGETING.md`.

## 1. Files

| File | Owner | Change |
|---|---|---|
| `supabase/migrations/20261128000019_u2_targeting_context.sql` | WP17 | Finalized from the draft (draft file removed). `t_category_affinity` (77 seed rows, seeded only into an empty table), `t_discount_guidance` (empty, source mandatory, percent max 100), `fn_discount_guidance(text[])`, `fn_host_context_u2`, `fn_offer_context` and `fn_host_brand_context` on top of it. |
| `supabase/functions/api/lib/selection.ts` | WP17 | New hides, factors, config, redeem-term hook, offer shape (sections 2 to 4). |
| `supabase/functions/api/lib/guidance.ts` | WP17 (new) | Guidance response, arithmetic line and warnings for the WP8 offer form. |
| `supabase/functions/api/lib/handlers.ts` | **shared** | `handleOffers` calls new `logPriceBandHides(sel, pid)` (1 in 10 orders, count only, no pid). Import line gains `hash32`, `SelectionResult`. No other change: `/offers` and `/claim` pick up the U2 rules through `fn_offer_context`, `selectOffers` and `isDealClaimable`. |
| `supabase/functions/admin/host.ts` | shared | **No change.** `/host/brands` still calls `fn_host_brand_context` + `hostBrandList`, both now U2. |
| `supabase/tests/db/env_migration.test.ts`, `supabase/tests/db/migrations.test.ts` | **shared** | No longer assume 013 is the last file / 12 files in total (every U2 builder hits this; take either side's version on merge, both only relax the check). |
| `supabase/functions/api/test/helpers.mjs` | **shared** | `reset()` also restores flags, targeting config and affinity rows, and truncates `t_discount_cohort`, `t_legal_acceptance`, `t_attributed_order` when they exist. `deal()` accepts `redeemMinSubtotal`, `discountType`, `discountValue`. New: `flag()`, `verifyHost()`, `uniqueCodes()` (opens a live cohort when 015 is present). |
| `supabase/functions/api/test/offers.db.test.mjs`, `review_fixes.db.test.mjs` | shared | Case 8 and the unique-code M5 test use `verifyHost` + `uniqueCodes`; case 9 is now 13 days hidden / 15 days shown; case 14 runs with `targeting_affinity` off (pure rotation check). |
| `supabase/functions/api/test/targeting.test.mjs`, `affinity.db.test.mjs` | WP17 (new) | Cases 17 to 33 and more (TARGETING.md section 6). |

Migration order: 019 detects the 014, 015 and 016 objects at run time (`to_jsonb(row) ->> col`,
`to_regprocedure` + `EXECUTE`), so it applies with or without them and the U2 values flow once they exist. A DB test
applies the 014 to 016 drafts on top and checks cohort expiry/stock, `learningConsent` and `serveArms`.

## 2. GET /offers response (for WP18 portal)

Unchanged top level: `{ offers: Offer[], pid, reason?, claimed? }`. Each `Offer`:

```ts
{
  dealId: number,
  title: string,
  description: string,
  image: string,
  category: string | null,
  validTill: string | null,      // U1 key, kept so the current portal keeps working; always equal to expiresAt
  expiresAt: string | null,      // ISO 8601. Unique codes: current cohort code_expires_at (015). Shared: deal valid_till.
                                 // Never null for a served offer (null deals are hidden as no_codes / valid_till_soon);
                                 // always at least validity.min_days_left_to_serve (14) days away when served.
  validityDays: number | null,   // unique-code offers: buyer gets at least this many days ("Use within {n}+ days");
                                 // null for legacy shared codes (fixed expiry: show expiresAt instead)
  discount: {
    type: "percentage" | "fixed_amount" | null,  // null for legacy deals without structured terms
    value: number | null,        // 15 = 15% for percentage; 300 = 300.00 in `currency` for fixed_amount
    minSubtotal: number,         // advertiser minimum spend in `currency`; 0 = no minimum
    currency: string | null,     // ISO 4217 upper case, advertiser currency
  },
  mode: "coupon" | "link",       // WP17 always "coupon". WP21 sets "link" for lift-test control serves.
  shopUrl?: string,              // present only when mode = "link" (WP21: website + sp token). Absent in WP17.
  brand: { id: number, name: string, tagline: string | null, logo: string, website: string },
}
```
Never in the response: codes, stats, scores, `learningConsent`, internal reason codes. New internal reasons
(`host_unverifiable`, `price_band`) appear only in `SelectionResult.excluded` (diagnostics), and `SelectionResult.ranking`
(tier, score, factors) is diagnostics only.

`/claim`: shape unchanged in WP17. Behaviour: `isDealClaimable` applies the same new hides, so a `price_band`,
`host_unverifiable` or `valid_till_soon` deal gets 409 `not_available`.

`/host/brands`: shape unchanged. `visible` still equals "an order with amount unknown would be offered this brand".
`host_unverifiable` and `valid_till_soon` show as reason `no_live_offer`; `price_band` never applies there.
Possible UI follow-up (not done, would change the admin contract): a dedicated reason such as
`needs_order_access` for unique-code brands on a host without `read_orders`.

## 3. Redeem-term hook (for WP20)

In `selection.ts`:
```ts
export function redeemTerm(d: Candidate, t: Targeting): number   // WP17: returns t.ranking.redeemNeutral (0.25)
```
WP20 replaces the body with:
```ts
return t.flags.advertiserLearning && d.brand.learningConsent === true
  ? (Number(d.stats.redemptions90d) + 1) / (Number(d.stats.claims90d) + 4)
  : t.ranking.redeemNeutral;
```
Contract: pure; reads only this deal's own `stats` and `d.brand.learningConsent` (filled by `fn_host_context_u2`
from `fn_legal_active(shop, 'advertiser_learning_consent')`, false without 014 or without a brand shop); returns a
number in (0, 1]; called once per eligible deal by `scoreDeal`, after all hides. `score = claimRate x (0.5 + redeemTerm)
x factors x rotation`, exploration floor `0.05 x (0.5 + redeemTerm)`. Test placeholder: `test.todo('28 (WP20) ...')`
in `targeting.test.mjs`; test 28/29 there already asserts non-consenting invariance.

Other hooks: `interestFactor()` (always 1, Update 3), offer `mode` / `shopUrl` (WP21, `ctx.serveArms` is already in the
context from `t_offer_serve.arm`).

## 4. Other exported API in selection.ts

- `targetingFrom(ctx): Targeting`, `DEFAULT_TARGETING` (flags + numbers, invalid values fall back to defaults).
- `evaluateDeal(d, ctx, settings, t?)`, `priceBandFit(d, ctx, t?)`, `affinityWeight`, `affinityFactor`,
  `scoreDeal(d, ctx, pid, t?) -> { score, factors }`.
- `score(d, pid, opts?)` and `selectOffers(ctx, opts?, limit?)` keep their signatures; `ScoreOptions` / `U1_SCORE` are
  kept for call-site compatibility and ignored (`useRedeemRate` is gone; the redeem term is per brand).
- `MIN_VALIDITY_MS` is removed (the rule is `t_targeting_config.validity.min_days_left_to_serve`, default 14).
- Context additions (all optional): `affinity`, `config`, `flags`, `serveArms`, `host.canVerifyOrders`,
  `hostOrder.verified`, candidate `redeemMinSubtotal`, `discountType`, `discountValue`, `validityDays`, `liftTest`,
  `liftControlBp`, `brand.learningConsent`.

## 5. Notes for other WPs
- WP8: `fn_discount_guidance(p_categories)` returns the rows; `guidanceResponse(rows)` builds
  `{label, rows, genericText}`; `discountExample`, `discountWarnings` give the form texts.
- WP8: draft 014 has `validity_days default 14`; the lead decided 21. 013's `validity.default_validity_days` is 14 too.
- WP9: selection reads the CURRENT cohort (`fn_current_cohort`); a unique deal with no live cohort is hidden `no_codes`.
  `helpers.uniqueCodes()` builds a live cohort for tests once 015 is in `supabase/migrations/`.
- WP10: `hostOrder` now carries `verified: true`; the price band uses it before the URL amount.
- Unique-code offers need `read_orders` (or `write_orders`) in `t_shop_install.granted_scopes` on the HOST.
