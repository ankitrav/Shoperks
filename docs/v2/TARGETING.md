# Shoperks targeting layer 1 (Update 2, WP17)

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
redeemTerm = 0.25 for every brand in WP17 (WP20 adds the consent-gated per-advertiser value)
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

Table `t_feature_flag` (`enabled` true/false):

| Flag | Off means |
|---|---|
| `targeting_affinity` | no affinity boost |
| `targeting_price_band` | no price-band factor and no `price_band` hide |
| `ranking_performance_terms` | claim rates ignored (static ranking: affinity, price band, rotation) |
| `advertiser_learning` | redemption term neutral for everyone (WP20) |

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
