# Release: never hand back a used coupon (migration 025)

Status 2026-12-31: built and tested locally, NOT on staging or production. Release only after Shopify's review ends.

**What changes:** a used, refunded or out-of-date coupon is never shown again. The buyer reads "You have already used this
coupon with this email. Please pick another offer." An unused coupon is still given back. Still one coupon per email per offer.

**Files:** `supabase/migrations/20261128000025_u2_used_coupon.sql`, `supabase/functions/api/lib/handlers.ts`, `portal-site/rewards.html`
(copy to `shoperks-website/public/rewards.html`). No Shopify app deploy, no new scope, the Thank You block is not touched.

**Order (staging first, then the same on production, run by the founder):**
1. Rewards page (website merge). 2. `api` function. 3. Migration 025. Each step also works with the older version of the others.

**Check:** claim with a throwaway email, place the order with the code, then a second order and claim with the same email:
"already used" message, no code, another offer can be claimed. Look at both messages on a phone.

**Rollback:** re-run `fn_claim_offer_v2` from migration 022 and `fn_claim_reveal_v2` from 017. The page and api can stay.
