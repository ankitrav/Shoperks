# Shoperks targeting layer 1 (Update 2, WP17; WP20 learning term; WP21 lift test)

How offers are matched to a host order, and how the founder changes it. Spec: `docs/v2/SCOPE_U2.md` section 4.
Code: `supabase/functions/api/lib/selection.ts`. Data: migration `20261128000019_u2_targeting_context.sql` plus the
flags and numbers of migration 013.

Everything here is hand-written rules and data about **context** (the host store's categories and this order's
amount), never about a person. No model is trained or fitted on any merchant's data; nothing adapts by itself.

## 1. What decides which offers a buyer sees

Hides come first, always. Boosts only reorder what is left.

| Step | Rule | Reason code (internal) |
|---|---|---|
| 1 | Supply: live, approved, started, not ended, not sold out, has an https website, not the host's own brand, advertiser installed, demo only on dev stores | `not_live` ... `no_website` |
| 1 | Unique-code offer without a live cohort or without codes | `no_codes` |
| 1 | Unique-code offer on a host that has not granted `read_orders` | `host_unverifiable` |
| 2 | Host controls: blocked brand, manual approval, uncategorised brand, blocked category, **same category without opt-in (competitor rule)** | `blocked_brand`, `not_approved`, `uncategorised`, `blocked_category`, `same_category` |
| 3 | Order: currency differs, below the host's minimum order | `currency_mismatch`, `below_min_order` |
| 4 | Fewer than 14 days left to use the code (all offers, legacy shared ones too) | `valid_till_soon` |
| 5 | Minimum spend far above this order (price band, below) | `price_band` |

A host with no categories sees no offers at all (`host_no_category`): without them the competitor rule cannot be proven.

Then the survivors are sorted by: tier (same-category opt-ins always last), score (below), fewest serves in the last
24 hours, deal id. One offer per brand, up to the host's maximum.

```
score = claimRate x (0.5 + redeemTerm)      claimRate = (claims30d + 1) / (serves30d + 20); 0.05 when flag off
        floor for new offers (under 200 serves): 0.05 x (0.5 + redeemTerm)
      x affinityFactor                      1 + 0.15 x w   (w = affinity weight 0..3, so 1.00 to 1.45)
      x priceFactor                         1.0 / 0.75 / 0.5 (price band)
      x interestFactor                      always 1 in Update 2
      x rotation                            0.85 to 1.15, fixed per (order, offer): fair turns between equals
redeemTerm = 0.25 (neutral), or, only for an advertiser with active learning consent (WP20, section 7):
             (redemptions90d + 1) / (claims90d + 4)   of that offer only
```

What this guarantees (each has a test):
- A boost never brings back a hidden offer, and never lifts a same-category offer above a normal one.
- A full affinity step (w = 3) always beats no affinity: 1.45 x 0.85 > 1.00 x 1.15. Smaller steps can be
  overturned by the rotation, so similar offers still take turns.
- New offers still get exposure (the floor), with or without affinity.
- With the targeting flags off, the order is exactly the Update 1 order.

## 2. Category complementarity (affinity) table: `t_category_affinity`

One row means: "a buyer who just bought from a **host_category** store is likely to want **brand_category**", with
a weight 1 (a little), 2 (clearly) or 3 (strongly). Directional: footwear to fashion is its own row. No row = weight 0.
For a host with several categories and a brand with several, the highest matching weight counts.

Rules the database enforces: both categories must exist in `t_category`; weight 1 to 3; the two categories must
differ (same category is the competitor case and is never boosted).

### How to edit it (Supabase dashboard, no deploy)
1. Supabase dashboard, project `shoperks`, Table Editor, table `t_category_affinity`.
2. Add a row: `host_category`, `brand_category`, `weight` (1 to 3), optional `note` (why). `updated_at` fills itself.
3. Change a weight: edit the cell. Remove a pairing: delete the row (do not set weight 0, the table refuses it).
4. The next `/offers` request uses the change (the table is read on every request; nothing is cached).
5. Category codes: table `t_category` (`fashion_apparel`, `footwear`, ...).

Or in the SQL editor:
```sql
insert into t_category_affinity (host_category, brand_category, weight, note)
values ('pets', 'food_snacks', 1, 'pet owners also buy treats for themselves')
on conflict (host_category, brand_category) do update set weight = excluded.weight, note = excluded.note;

delete from t_category_affinity where host_category = 'pets' and brand_category = 'home_decor';
```
Re-running migration 019 never overwrites your edits: the seed below is inserted only when the table is empty.

### Seed (77 rows, hand-written)
| Host category | Brand categories (weight) |
|---|---|
| art_crafts | books_stationery 2, home_decor 2 |
| baby_kids | toys_games 3, books_stationery 2 |
| bags_luggage | fashion_apparel 2, footwear 2, eyewear 1 |
| beauty_makeup | beauty_skincare 3, fragrance 2, haircare 2, jewelry_watches 1 |
| beauty_skincare | haircare 3, beauty_makeup 2, fragrance 2, grooming_personal_care 2, wellness_ayurveda 2 |
| beverages | food_snacks 3, kitchen_dining 2 |
| books_stationery | art_crafts 2, beverages 1, toys_games 1 |
| electronics | mobile_accessories 3 |
| eyewear | fashion_apparel 2, footwear 1 |
| fashion_apparel | bags_luggage 3, footwear 3, eyewear 2, fragrance 2, jewelry_watches 2, beauty_makeup 1, grooming_personal_care 1 |
| fitness_sports | footwear 3, health_supplements 3, beverages 1 |
| food_snacks | beverages 3, kitchen_dining 2, health_supplements 1 |
| footwear | fashion_apparel 3, bags_luggage 2, fitness_sports 2 |
| fragrance | beauty_skincare 2, jewelry_watches 2, fashion_apparel 1 |
| furniture | home_decor 3, kitchen_dining 1 |
| gifts | fragrance 2, home_decor 2, jewelry_watches 2, food_snacks 1 |
| grooming_personal_care | fragrance 2, haircare 2, fashion_apparel 1, fitness_sports 1 |
| haircare | beauty_skincare 3, grooming_personal_care 2 |
| health_supplements | fitness_sports 3, food_snacks 2, wellness_ayurveda 2, beverages 1 |
| home_decor | furniture 3, art_crafts 2, kitchen_dining 2 |
| jewelry_watches | bags_luggage 2, fashion_apparel 2, fragrance 2, gifts 1 |
| kitchen_dining | beverages 2, food_snacks 2, home_decor 2 |
| mobile_accessories | electronics 2 |
| pets | home_decor 1 |
| toys_games | baby_kids 3, art_crafts 2, books_stationery 2 |
| wellness_ayurveda | beauty_skincare 2, beverages 2, health_supplements 2 |

`other` and `pending` have no rows on purpose.

## 3. Price-band fit

`r = advertiser minimum spend / this order's amount`. Used only when the offer has a minimum spend, the order amount
is known (the webhook-verified host order first, the amount in the portal link second) and both currencies are known
and equal. Unknown amount: no effect. The merchant dashboard (`/host/brands`) never applies it (amount unknown).

| r | Effect |
|---|---|
| no minimum, or amount unknown | factor 1.0 |
| up to 1.5 | factor 1.0 |
| over 1.5, up to 3 | factor 0.75 |
| over 3, up to 6 | factor 0.5 |
| over 6 | hidden (`price_band`); a claim for it is refused too |

Example: a buyer who spent INR 800 never sees "INR 300 off on orders over INR 5,000" (r = 6.25).

## 4. Numbers and switches the founder can change

Table `t_targeting_config` (one JSON per key), edited in the dashboard; read on every request. A missing or invalid
value (not a number, out of range, bands out of order) falls back to the default below, so a typo never breaks offers.

| Key | Field | Default | Allowed |
|---|---|---|---|
| `ranking` | `affinity_step` | 0.15 | 0 to 1 |
| `ranking` | `affinity_max_weight` | 3 | 0 to 3 |
| `ranking` | `redeem_neutral` | 0.25 | 0.01 to 1 |
| `price_band` | `full_upto`, `mid_upto`, `low_upto` | 1.5, 3, 6 | must be in this order |
| `price_band` | `mid_factor`, `low_factor` | 0.75, 0.5 | 0.01 to 1 |
| `validity` | `min_days_left_to_serve` | 14 | 1 to 60 |
| `lift` | `window_days` | 30 | 1 to 90 (attribution window and the report wording) |
| `lift` | `min_serves_per_arm`, `min_orders_total`, `min_orders_control` | 1000, 30, 5 | minimum sample before the lift report shows a number |

Table `t_feature_flag` (`enabled` true/false):

| Flag | Off means |
|---|---|
| `targeting_affinity` | no affinity boost |
| `targeting_price_band` | no price-band factor and no `price_band` hide |
| `ranking_performance_terms` | claim rates ignored (static ranking: affinity, price band, rotation) |
| `advertiser_learning` | redemption term neutral for everyone (WP20) |
| `lift_test` | every new serve is `coupon` (WP21); default off until WP16 confirms the landing token. Stored arms are kept. |

## 5. Discount-depth guidance: `t_discount_guidance`

Shown on the advertiser offer form (WP8, `GET /api/admin/advertiser/guidance`, via `fn_discount_guidance` and
`api/lib/guidance.ts`). Ships **empty**. Add a row only from a public source you have read:

```sql
insert into t_discount_guidance (category, unit, typical_min, typical_max, source_name, source_url, as_of, note)
values ('footwear', 'percent', 10, 20, '<report title, publisher>', 'https://<link to the report>', '2026-10-01', '<what it measured>');
```
`category` null = all categories. `unit` is `percent` (max 100) or `amount_inr`. `source_name`, an `https://`
`source_url` and `as_of` are required by the database. With no row the form shows only the generic text. These
numbers are never computed from Shoperks, Shopify or store data.

## 6. Tests
`supabase/functions/api/test/targeting.test.mjs` (pure) and `affinity.db.test.mjs` (local Postgres): SCOPE_U2 4.5
cases 17 to 33, price-band boundaries, config fallbacks, a property test that boosts never change which offers are
shown, the fairness floor, the U1 order with flags off, and `/host/brands` == `/offers`.
WP20 and WP21: `targeting.test.mjs` (cases 28, 29, the spy test, hides always win), `lift.test.mjs` (arms and
statistics, pure) and `lift_learning.db.test.mjs` (consent and revoke through the real consent function, arms stored
and reused, link-arm claims refused, the report endpoint and its ownership check).

## 7. Advertiser learning term (WP20) and why it is within Shopify's API Terms

### Exactly what is computed
For each offer that already passed every hide (section 1), at the moment a buyer opens their rewards page:

```
if flag advertiser_learning is on
   and fn_legal_active(advertiser shop of this offer's brand, 'advertiser_learning_consent') is true:
     redeemTerm = (r + 1) / (c + 4)
        r = redemptions of THIS offer's codes in the last 90 days (t_daily_metrics.redemptions, rolled up from
            t_redemption: orders on the advertiser's own store that used a code of this offer)
        c = claims of THIS offer in the last 90 days (coupons buyers took for it), r capped at c
else:
     redeemTerm = ranking.redeem_neutral = 0.25
score = claimRate x (0.5 + redeemTerm) x factors x rotation        (section 1)
```

Worked example: an offer with 40 claims and 10 redemptions gets (10 + 1) / (40 + 4) = 0.25, the same as an offer
with no consent: an average result neither helps nor hurts. 30 of 40 redeemed gives 31 / 44 = 0.70 (score x 1.6
against neutral); 0 of 40 gives 1 / 44 = 0.02 (score x 0.70). The term only reorders that advertiser's eligible offers
among the others; it decides which of the advertiser's own offers fills its one slot per brand.

Code: `redeemTerm()` in `supabase/functions/api/lib/selection.ts` (constants `REDEEM_PRIOR = {redemptions: 1,
claims: 4}`). Consent: `fn_host_context_u2` (migration 019) reads `fn_legal_active` for each brand's own shop on every
request. Nothing about the term is stored, cached or written back; there is no job that updates anything.

### Whose data the denominator is (review U2 L5)
`c` (claims of this offer) counts buyer actions on OTHER merchants' Thank You pages, not only the consenting advertiser's
own data. The advertiser's consent does not obviously cover those host-derived counts. This is listed for the lawyer
with the U1 claim-rate term (LEGAL_REVIEW L1, item (b)); until answered the flag `advertiser_learning` stays off
(ROLLOUT_U2 11.4 runs only after L1 and L5). If the answer is no, the fallback is a denominator from the advertiser's own
data only (for example redemptions per serve-token click on its own store).

### What it is not
- Not a trained, fitted or tuned model. The two constants (1 and 4) are written by hand and are the same for everyone;
  their ratio equals the neutral value so "no data" and "no consent" rank the same. No parameter is ever estimated
  from data, and there is no feedback loop that changes the formula.
- Not pooled. It reads only the offer's own two counts. No prior, average, weight or threshold is computed from other
  advertisers or other merchants, and no other brand's numbers enter a brand's score. A test spies on every stats
  read during selection to prove it (`targeting.test.mjs`, "no code path reads another brand's redemption counts").
- Not a penalty for saying no. Without consent (or after a revoke) the offer gets 0.25, exactly what a consenting
  offer with no data gets; its own redemption data is never read.
- Not able to un-hide. The term runs only after the competitor rule, host blocks, manual approval, validity and the
  price band have removed offers; same-category opt-ins stay in the last tier whatever their score.

### Why this is within the terms
Shopify API License and Terms of Use, section 2.3.24 (page dated 7 October 2026): no use of Shopify-derived data,
"including any anonymous, aggregate, or derived forms of data", to "create, develop, train, fine tune, or improve any
machine learning or artificial intelligence systems", except with Shopify's written consent or, for Merchant Data of
a specific store, that merchant's consent. The term above:
1. uses only data of the merchant that consents (its own offer's redemptions on its own store; the claim count is the
   number of coupons of its own offer that Shoperks handed out), and is used only to rank that merchant's own offer;
2. is switched on only by that merchant's explicit, separately ticked and recorded consent (`t_legal_acceptance`:
   document `advertiser_learning_consent`, version, text hash in `t_legal_doc`, Shopify staff user id, time), and is
   off by default;
3. is a fixed formula evaluated at request time (inference only, in the words of Shopify staff quoted in
   SCOPE_U2 section 1), not a system that is trained or improved; we still gate it on consent to stay conservative;
4. never moves data between merchants (API Terms 6.2.8): nothing derived from one advertiser is shown to or used for
   another, and hosts see none of it.
If the term ever had to go, `advertiser_learning = false` makes every brand neutral at once (no deploy).

### Consent, toggle and revoke
- Onboarding: the separate unticked checkbox when turning on Publish offers (WP8, `POST /advertiser/enable`).
- Settings, card "Use my results" (`admin-app/src/ui/LearningCard.tsx`): shows on/off and since when, a switch, and
  "What we use". Off calls `PUT /api/admin/advertiser/consent {learning:false}` -> `fn_advertiser_consent_set` ->
  `fn_legal_revoke` (sets `revoked_at`, `revoked_by`).
- Effect of a revoke: immediate. The very next `/offers` reads `fn_legal_active` again and the offer is back on 0.25
  (DB test "revoke takes effect on the very next /offers"). Turning it on again records a new acceptance.

## 8. Coupon lift test (WP21): what is measured

Randomised measurement reported only to the advertiser it belongs to (SCOPE_U2 section 1: allowed without consent;
no model, nothing learned, nothing pooled). Flag `lift_test` (default off); per offer `lift_test` (the advertiser's
"Measure what your coupon adds" checkbox, on by default for new offers) and `lift_control_bp` (500 = 5%).

- Arm of a serve: `bucket = FNV-1a32("lift:" + pid + ":" + dealId) mod 10000`; `link` when the flag is on, the offer
  is in the test and `bucket < lift_control_bp`, else `coupon`. Decided at the order's first serve of that offer and
  stored in `t_offer_serve.arm`; later requests always reuse the stored arm (also after the share or the flag changes).
  Per offer, not per order: the buyer still has the other offers.
- Never nothing to claim (review U2 M2, `orderArms()` in `selection.ts`): an order with one offer is never in the test;
  when every offer of an order is in the test, the best-ranked one is shown as a coupon and stored with
  `t_offer_serve.lift_excluded = true`. Whether a serve is in the test depends only on the offers' test settings and
  ranks, never on a lift bucket, so among included serves the arm is the offer's own assignment and the control share
  is unchanged. Excluded serves count in neither arm (`fn_lift_counts`, migration 022).
- Link arm: same card position, "Visit {brand}" with the brand website plus `sp=<serve token>`, no claim form; `/claim`
  answers 409 `not_available` (handler, `isDealClaimable` and SQL), even before `/offers` stored the arm.
- Outcome: confirmed advertiser orders whose landing URL carried that serve's token within `lift.window_days` (30)
  (`t_attributed_order`, matched by token). Code-only orders are shown separately and never used for the result.
- Report: `GET /api/admin/advertiser/offers/:id/lift` (owner only, `fn_advertiser_lift`, migration 021) ->
  `api/lib/lift.ts`: Wilson interval per arm, Newcombe hybrid score interval for the difference in order rate (shown
  as orders per 1,000 views), Welch interval for revenue per view, relative lift only with 10+ link-arm orders.
  "Not enough data yet" (and no comparison at all) below the `lift` minimums; "No clear difference yet" while the
  interval includes 0. Revenue is summed per serve before squaring (one serve token can bring several orders; review
  U2 L3). The two differences use a 99% interval (z = 2.576), not 95%, because the report updates continuously and can
  be read at any time; the report says so in its limits. Shown on the offer page (`admin-app/src/ui/LiftReport.tsx`).
