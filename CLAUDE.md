# CLAUDE.md — Shoperks

> Project memory for the Shoperks Shopify app. Read this first when resuming work.
> Last updated: 2026-12-31

## What Shoperks is

A **cross-store post-purchase offer network** for Shopify D2C brands. After checkout, a banner on the
Thank You (order confirmation) page invites the buyer to claim an exclusive coupon from a *partner
brand*. Tagline: "Partner perks. Zero ad spend." Free for everyone today; planned fee: 5% paid by the brand on the coupon (was 7%, changed 2026-12-24).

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

19. **Company identity details must match official records, everywhere.** Shopify's Partner Health form (Organization
    settings, business details) requires information that matches the legal documents exactly. Never list a planned
    director or owner before the change is official. Order: change the company record (MCA) first, then update
    Shopify, payouts and the legal texts. Plan: project doc `claude/Company_Director_Change_Plan.md`.

20. **Partner Health gates shipping from early January 2027.** App Store submissions and app version releases are
    blocked until the organization shows "Good" (business details complete, owner or admin identity verified, payout
    check if asked). Look at it before planning any submission or deploy date.

21. **Vercel Pro blocks deploys whose latest commit author is not a team member** (`TEAM_ACCESS_REQUIRED`). Claude's
    commits trigger it. Staging: deploy a copy outside the repo (`docs/v2/STAGING_REDEPLOY_2026-12-15.md`).
    Production site: the founder merges with a merge commit.

22. **Uninstalling removes the Thank You block.** Banner health must not rely on old impressions (migration 024).

23. **A CSS `display` rule beats the `hidden` attribute.** Keep `[hidden]{display:none!important}` in portal pages.

24. **ID tokens: compare `iss` and `dest` as exact strings** (`https://{shop}/admin`, `https://{shop}`), not hostnames.

25. **Check the built page, not only the diff.** The website title fix was undone by a second script in the browser
    (`ClientSEO`). Keep titles and previews server-rendered in `app/layout.tsx` only.

26. **Offers show only on orders in the brand's currency** (`currency_mismatch`). New dev stores take the company's
    country (INR), Store A sells in USD. Set the store currency BEFORE creating an offer: an offer keeps its currency.
    The app re-reads the shop profile once a day (`t_shop_install.profile_refreshed_at`).

27. **A claim email is used up per offer, even after the coupon is redeemed.** `already_have` (409) returns the OLD code,
    also when it is already used. On 2026-12-31 App Review typed `reviewer-test@shoperks.in`, the email visible in our
    video, and got our used code from 30 December instead of a new one. Before any demo, review or video: use a
    throwaway email, then free it (`docs/v2/submission/reset_test_claims.sql`), and say "use an email you have not used
    before" in testing instructions. Fix READY, NOT LIVE: branch `fix/used-coupon`
    (migration 025). Release only after the review: `docs/v2/RELEASE_USED_COUPON_FIX.md`.

## Current status (2026-12-31)
- **Production runs Update 1 + 2** since 2026-12-23: app version `shoperks-rewards-7`, api v7, migrations to 024.
  Result and rollback: `docs/v2/ROLLOUT_PROD_U1U2.md`. Full flow verified live on 2026-12-24.
- App Review paused v1 on 2026-12-08 (ref 136827, requirement 2.2.1).
  **Update 1 + 2 SUBMITTED 2026-12-31 14:25 IST**, waiting for a reviewer. Freeze: no change to production, the two
  review stores, their passwords or the YouTube video until Shopify replies.
- App Store visibility is limited (direct URL only). Keep it so until approval AND `review_mode_off.sql` is run, then the
  founder clicks "Make fully visible".
- Review stores: Store A `shoperks-dtpxf0et` (host, USD), Store B `shoperks-partner-demo` (brand, USD). Do not change them
  or production while in review.
- Staging: Supabase `xkzvpkompvtdgudtxmls`, stores `shoperks-staging`, `shoperks-staging-brand`, `shoperks-fresh-install`,
  Vercel `shoperks-staging.vercel.app`.

## Before Update 1 + 2 is submitted
1. DONE 2026-12-24: `docs/v2/submission/review_mode_on.sql` run on production (run `review_mode_off.sql` right after approval).
   Form texts: `docs/v2/submission/`. No staff logins: the form forbids test store credentials.
2. DONE 2026-12-31: screencast https://youtu.be/I7TQFQQAQFw (Unlisted, Shoperks-Tech channel, 3:05, subtitles), link saved in the form;
   sources in `docs/v2/submission/video/`. The 2.2.1 answer is the first block of the testing instructions.
   DONE 2026-12-31: Store B storefront password added, submitted by the founder. Shopify's automated checks
   expire after 30 days: re-run them on the App Store review page if they show as expired.
3. Full lawyer review before charging brands, not before submitting.

Full runbook: `docs/SHOPIFY_SUBMISSION.md`. Architecture: `docs/ARCHITECTURE.md`. Context: `docs/SHOPERKS_CONTEXT.md`.

## Commands
```bash
cd ~/shoperks/shopify-app && npm run dev        # local dev on the STAGING app "Shoperks Dev" (needs Node 22, .env.staging)
npm run deploy:staging                          # release to Shoperks Dev (then RE-ADD the block on the staging store!)
SHOPERKS_CONFIRM_PROD=shoperks-rewards npm run deploy:prod   # LIVE app only (then RE-ADD the block!)
# plain `npm run deploy` refuses. Staging setup: docs/v2/STAGING.md; every staging command via scripts/guard-prod.sh
git push ankitrav main                          # remote 'ankitrav' = github.com/ankitrav/Shoperks
```
