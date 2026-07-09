# Shoperks — App Store Submission Runbook (do this today)

Partner org: https://partners.shopify.com/5039217/

## Step 1 — Create/link the app (~5 min, your machine)

```bash
cd shopify-app
npm install
npm run dev   # or: shopify app config link
# → log in, pick the Partner org, choose "create new app" → name: Shoperks: Thank You Page Rewards
# The CLI writes the real client_id into shopify.app.toml
```

## Step 2 — Set the GDPR secret (required; reviewers test this)

Partner dashboard → your app → **Client secret** → copy, then:

```bash
supabase secrets set SHOPIFY_API_SECRET=<client secret> --project-ref uaokecumrzewyrtxzxov
```

## Step 3 — Test on your dev store (~15 min)

1. `npm run dev` → press `p` to preview → install on dev store.
2. In the **checkout editor** (Settings → Checkout → Customize), open the **Thank You page**, add the "Shoperks Perks Banner" block, optionally customize title/message/CTA.
3. Place a test order → banner appears → click → portal opens with 3 demo offers → claim with a test email + consent → coupon code revealed.
4. Verify events: Supabase dashboard → `t_event_log` should show impression → click → portal_view → deal_selected → coupon_allocated.

## Step 4 — Deploy the extension

```bash
npm run deploy   # creates the app version incl. GDPR webhook config
```

## Step 5 — Listing (Partner dashboard → Distribution → Shopify App Store)

- **Name:** Shoperks: Thank You Page Rewards
- **Tagline:** Post-purchase partner offers
- **Short description:** Turn your Thank You page into a revenue moment — customers claim exclusive partner-brand offers after checkout, and your store gets featured across the network. Zero ad spend.
- **Category:** Marketing → Upsell/cross-sell
- **Pricing:** Free (launch offer for founding brands)
- **Privacy policy URL:** `https://uaokecumrzewyrtxzxov.supabase.co/functions/v1/portal/privacy`
- **Support email:** support@shoperks.com
- **Screenshots (3–5, 1600×900):** banner on Thank You page · portal with offers · consent + coupon reveal · (optional) checkout-editor customization
- **App icon:** 1200×1200
- **Review notes (paste):** "Extension-only app, no API scopes requested, no customer PII read from Shopify. Demo: install on the dev store below, place a test order, the banner appears on the Thank You page. GDPR webhooks live at /functions/v1/gdpr (HMAC-verified). Demo store: <your-dev-store>.myshopify.com / <credentials>."

## Step 6 — Submit

Distribution → **Submit for review**. Typical review: a few days to ~2 weeks. Common rejection causes already handled: GDPR webhooks (✓ HMAC + 401), excessive scopes (✓ zero), broken buyer flow (✓ silent fallback), missing privacy policy (✓), listing/pricing mismatch (✓ free everywhere).

## Pre-submit checklist

- [ ] `shopify.app.toml` has real client_id (Step 1)
- [ ] `SHOPIFY_API_SECRET` set in Supabase (Step 2)
- [ ] End-to-end test passed on dev store (Step 3)
- [ ] `npm run deploy` succeeded (Step 4)
- [ ] Screenshots + icon uploaded, privacy URL set (Step 5)
- [ ] Demo store credentials in review notes
- [ ] Replace demo brands with the ~10 soft-approved D2C brands' real deals when ready (SQL in supabase/README.md context; or ask Claude)

## After approval

- Point `offers.shoperks.com` (or similar) at the portal, update `application_url` + extension `API_BASE`.
- Onboard founding brands: insert into `t_partner_brand` + `t_partner_deal` with real coupon codes created in their stores (launch promo: 3 months free + 20% lifetime, per pricing doc).
- v1.1: session-token verification on ingest, automated redemption attribution, merchant dashboard (FastAPI), Shopify Billing (₹499/₹1,499/₹4,999 tiers).
