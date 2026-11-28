# CLAUDE.md — Shoperks

> Project memory for the Shoperks Shopify app. Read this first when resuming work.
> Last updated: 2026-08-13

## What Shoperks is

A **cross-store post-purchase offer network** for Shopify D2C brands. After checkout, a banner on the
Thank You (order confirmation) page invites the buyer to claim an exclusive coupon from a *partner
brand*. Tagline: "Smarter offers. Zero ad spend." Merchants pay only on redemption (zero-CAC).

- **Company:** SHOPERKS PRIVATE LIMITED, New Delhi. CIN U62011DL2025PTC451768.
- **Founder:** Ankit Rav. Domain: https://www.shoperks.in
- **Business model:** commission on redeemed coupons; launching **free** to get installs + reviews first.

## Architecture (as built)

**Extension-only Shopify app + Supabase runtime + static portal on shoperks.in.**

```
Buyer checks out → Thank You page → Shoperks Perks Banner (Checkout UI extension)
  ├─ banner = pure <Link> + <Image> (NO network_access capability — see lesson #1)
  ├─ logo image = /api/px beacon → logs impression, 302s to real logo
  └─ "View my rewards →" links to https://www.shoperks.in/rewards.html?shop=&order=&amount=&currency=&code=
        → portal (static HTML in shoperks-website repo) reads URL params
        → POST /api/ingest (registers order) → GET /api/offers → POST /api/claim (consent-gated)
        → coupon revealed → CTA to partner store
```

### Components & where they live
- **Shopify app:** `github.com/ankitrav/Shoperks` → `shopify-app/` (this repo). Extension at
  `shopify-app/extensions/thank-you-perks/`. Config `shopify.app.shoperks.toml`.
- **Backend:** Supabase project `shoperks`, ref **`uaokecumrzewyrtxzxov`**, region ap-south-1 (Mumbai).
  Edge functions: `api` (ingest/offers/track/claim/px), `gdpr` (HMAC webhooks), `portal` (legacy — superseded by static site).
- **Portal (customer-facing):** `github.com/ankitrav/shoperks-website` → `public/rewards.html` +
  `public/rewards-privacy.html`, served at shoperks.in via Vercel. Source copy also in this repo at `portal-site/`.
- **FastAPI backend** (`backend/`): legacy full-stack template, kept for a future merchant dashboard. Not deployed.

### Key IDs
- Supabase project ref: `uaokecumrzewyrtxzxov`
- Shopify app client_id: `f8fafa2631a520fdb037fa9649af2d95`
- Shopify Partner org: `225802774` (partners.shopify.com/5039217)
- Dev store: `shoperks-dtpxf0et.myshopify.com`, visitor code `utwewm`

## Data model (Postgres, all RLS deny-by-default)
`t_partner_brand` → `t_partner_deal` (allocated_count/max_allocations) → `t_coupon_allocation`
(unique deal+contact_hash, idempotent). Orders: `t_order_ingest_log` (raw JSONB) → `t_partner_order`.
Analytics: `t_event_log` (impression→click→portal_view→deal_selected→coupon_allocated→redemption).
Compliance: `t_gdpr_request`, `t_shop_install`. Coupon allocation is race-safe via `fn_allocate_coupon` (row lock).

## HARD-WON LESSONS (do not relearn these)

1. **Checkout UI extensions can't get `network_access` on the migrated Dev Dashboard.** The "Allow
   network access" button no longer exists post-migration, so an extension that declares
   `network_access = true` **cannot be released**. FIX: the banner makes NO fetch calls — it passes order
   context as URL params on the portal link, and logs impressions via an `<Image>` beacon (`/api/px`).
   Zero capabilities = instant release + faster review.

2. **After every `npm run deploy`, the app block must be RE-ADDED to the Thank You page** in the
   checkout editor (Settings → Checkout → Customize → Thank you → Add app block). Clicking "Clean dev
   preview" in the Dev Console also removes it. This silently broke testing for ~2 weeks — the banner
   simply wasn't on the page. Always verify block placement after deploy.

3. **Shopify API versions expire (~12 months).** `2025-01` was already dead. Extension is pinned to
   API `2025-07` with `@shopify/ui-extensions[-react] 2025.7.x` (the `2026.x` library line is a different
   package generation — don't assume it maps to an api_version). Check supported versions before bumping.

4. **Shopify CLI needs Node 22.8+** (uses `enableCompileCache`). Node 20 crashes it.

5. **Supabase free tier pauses after ~1 week idle.** This took the backend down twice. Symptoms: 503s
   then, on wake, transient 500s ("table not in schema cache") for ~90s while PostgREST rebuilds. MUST
   upgrade to Pro before/at launch. To wake manually: `restore_project` then wait ~2 min.

6. **`supabase.co` force-rewrites edge-function `Content-Type` to `text/plain`** for HTML responses —
   that's why the portal moved to static hosting on shoperks.in (Vercel serves proper `text/html`).

7. **Dev store checkout uses Bogus Gateway:** card number `1` = approved, `2` = declined, `3` = error.
   Any future expiry, any 3-digit CVV. Real card formats are rejected.

8. **Store password is a visitor gate, not a credential** — it's shown in plaintext at admin →
   Online Store → Preferences. Current code: `utwewm`.

## Current status (2026-08-13)
- ✅ Extension released (`shoperks-rewards-3`), verified end-to-end on a real order.
- ✅ Full funnel captured in DB; portal + claim working on live domain.
- ✅ Test data cleaned; DB pristine. 3 demo brands + 3 demo deals seeded.
- ⏳ NOT yet submitted to App Store.

## Before App Store submission (blockers)
1. **Upgrade Supabase to Pro** (~$25/mo) — free tier pausing = review rejection.
2. **Re-set `SHOPIFY_API_SECRET`** in Supabase to the *current* client secret (verify not rotated),
   else GDPR webhooks fail HMAC: `supabase secrets set SHOPIFY_API_SECRET=<secret> --project-ref uaokecumrzewyrtxzxov`
3. Listing assets: icon 1200×1200, 3–5 screenshots (banner, portal, coupon reveal), descriptions.
4. Review notes: dev store + visitor code `utwewm` + "add the app block to the Thank You page first".
5. Replace "(Demo)" offers with real partner-brand deals before real installs.

Full runbook: `docs/SHOPIFY_SUBMISSION.md`. Architecture: `docs/ARCHITECTURE.md`. Context: `docs/SHOPERKS_CONTEXT.md`.

## Commands
```bash
cd ~/shoperks/shopify-app && npm run dev        # local dev on the STAGING app "Shoperks Dev" (needs Node 22, .env.staging)
npm run deploy:staging                          # release to Shoperks Dev (then RE-ADD the block on the staging store!)
SHOPERKS_CONFIRM_PROD=shoperks-rewards npm run deploy:prod   # LIVE app only (then RE-ADD the block!)
# plain `npm run deploy` refuses. Staging setup: docs/v2/STAGING.md; every staging command via scripts/guard-prod.sh
git push ankitrav main                          # remote 'ankitrav' = github.com/ankitrav/Shoperks
```
