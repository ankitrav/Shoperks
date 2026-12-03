# CLAUDE.md — Shoperks

> Project memory for the Shoperks Shopify app. Read this first when resuming work.
> Last updated: 2026-12-03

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
   API `2026-10` (v1 as submitted, branch `v2/baseline`, and v2; branch `main` is stale at `2025-07`, never
   deploy from it). Metafield `owner_type` becomes required in `2027-01`. Check supported versions before bumping.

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

9. **Order webhooks need a protected customer data declaration, even for a test app on dev stores.**
   `deploy` fails with "not approved to subscribe to webhook topics containing protected customer data"
   until Dev Dashboard → app → Settings → Protected customer data has Level 1 saved (we use reasons App
   functionality + Analytics, no Level 2 fields). Dev stores need no Shopify review; production does.

10. **Adding a required scope prompts each existing install on its next admin open** (Shopify's "Update"
    screen), and `app/scopes_update` arrives. Optional scopes (`write_discounts`) are requested in-app via
    `shopify.scopes.request`. Both approvals are the merchant's click, never ours without consent.

11. **Unique-code cohorts open only after the brand is approved** (`fn_advertiser_review`), then
    `code_pool_refill` (every 10 min) creates the Shopify discount and bulk-adds codes. Approve first,
    then wait. To run a job now: replay its `cron.job.command` (net.http_post with the vault secret).

12. **Password-locked dev stores force discount links to `copy` mode**: `/discount/X` redirects to
    `/password`, so the probe refuses `auto`. Auto-apply and the `sp` token in `landing_site` can only be
    proven on a store without the password page.

13. **`t_legal_doc` must hold every consent and terms version before the matching code runs**, or claims
    fail (`consent_version_unknown`) and "Publish offers" shows "not open yet". Staging seeds:
    `supabase/staging/seed_u1.sql`, `seed_u2.sql`. Production loads `docs/v2/compliance/t_legal_doc.sql`
    only after each text is published at its URL.

14. **Never install the LIVE app on a staging store.** It happened once: the live block was saved on
    shoperks-staging and would have sent test traffic to production. Staging uses only "Shoperks Dev"
    (client `638b85987e4955599379b57b398ed873`); every staging command goes through `scripts/guard-prod.sh`.

15. **Shopify rules change fast and with short notice.** IP allowlists became mandatory for public apps on
    2026-11-20 with 15 days' notice (no allowlist = delisted, no new installs); expiring offline tokens are
    required from 2027-01-01. Weekly scheduled task "Shoperks Shopify rules watch" (Mondays 9:34 IST)
    diffs against `docs/v2/compliance/SHOPIFY_RULES_AUDIT_2026-12-03.md`. Read its latest note first.

16. **Supabase CLI 3.5 outside a terminal needs `--yes` (secrets) and `--remote` (db/migration).** On the
    founder's Mac, pasting a line of three backticks opens a hidden subshell that swallows output: open a
    new Terminal window. Login fails at the 20-token limit: delete old CLI tokens.

17. **Real-store facts now proven (staging, 2026-12-03):** Thank You `order.id` equals the webhook order
    `id` (the pid formula holds); order webhooks arrive about 2 s after checkout with `include_fields`;
    app-created codes are single use (Shopify enforces "usage limit"); redemption is matched under 1 s.
    Evidence: `docs/v2/SPIKES.md`.

18. **Every public surface must match the Shopify listing.** On 2026-12-03 shoperks.in still said
    "AI-recommended", "AI matches on buyer profile", "only pay on redemptions", "3 months free" and a 7% fee
    calculator while v1's listing says Free, no billing, no customer data. Mismatches like that invite review
    questions (off-platform billing, data use). Fixed by a minimal hotfix (shoperks-website PR #2). Source of
    truth for every claim: `docs/marketing/MESSAGE_SOURCES.md`; update it on every release or pricing
    decision. The Monday "Shoperks content desk" task checks all surfaces against it.

## Current status (2026-12-03)
- v1 submitted to the App Store 2026-11-28, in review. Production frozen during review: never touch the
  review store `shoperks-dtpxf0et`, production Supabase `uaokecumrzewyrtxzxov` or live client `f8fafa26...`.
- v2 on branch `v2/integration`: Update 1 verified on real staging stores; Update 2 core loop (webhook-
  verified claim, unique code, single use, redemption matching) verified. Open checks and blockers:
  project doc `claude/Shoperks_v2_Progress_2026-11-28.md`, `docs/v2/ROLLOUT_U1.md`, `ROLLOUT_U2.md`.
- Staging: Supabase `xkzvpkompvtdgudtxmls` (delete after testing), stores `shoperks-staging` (host) and
  `shoperks-staging-brand` (advertiser), Vercel `shoperks-staging.vercel.app`.

## Before v2 goes live (blockers)
1. IP allowlist on the production app (Supabase ASNs plus India), see lesson 15.
2. Remaining staging checks, then a real partner brand and deal.
3. Protected customer data Level 1 for the production app; lawyer review of `docs/v2/compliance/LEGAL_REVIEW.md`.
4. Add `gift-icon.png` to shoperks.in and load `t_legal_doc.sql` before the api deploy (ROLLOUT_U1).

Full runbook: `docs/SHOPIFY_SUBMISSION.md`. Architecture: `docs/ARCHITECTURE.md`. Context: `docs/SHOPERKS_CONTEXT.md`.

## Commands
```bash
cd ~/shoperks/shopify-app && npm run dev        # local dev on the STAGING app "Shoperks Dev" (needs Node 22, .env.staging)
npm run deploy:staging                          # release to Shoperks Dev (then RE-ADD the block on the staging store!)
SHOPERKS_CONFIRM_PROD=shoperks-rewards npm run deploy:prod   # LIVE app only (then RE-ADD the block!)
# plain `npm run deploy` refuses. Staging setup: docs/v2/STAGING.md; every staging command via scripts/guard-prod.sh
git push ankitrav main                          # remote 'ankitrav' = github.com/ankitrav/Shoperks
```
