# Shoperks v2 SCOPE

Status: DRAFT for lead review. Author: scope agent. Date: 2026-11-28.
Baseline: branch `v2/baseline` (v1 as submitted, in App Store review). Live edge function `api` is deployed version 5; its source is identical to `supabase/functions/api/index.ts` (header still says "v3").

Nothing in this document has been deployed or applied. Draft SQL is in `supabase/migrations_v2_draft/`.

---

## 0. Decisions at a glance

| Topic | Decision |
|---|---|
| Admin UI | Embedded app in Shopify admin (App Bridge + Polaris web components), static Preact SPA on Vercel at `shoperks.in/app`. Non-embedded is rejected (req 2.2.2). |
| Auth | Shopify managed installation + token exchange. Expiring offline tokens (`expiring=1`), AES-GCM encrypted in `app_private.shop_token`. |
| Backend | New edge functions `admin` (session-token auth), `webhooks` (HMAC), `jobs` (cron secret). Existing `api` keeps public portal endpoints. Vercel rewrites `/api/admin/*` to the `admin` function so calls are same-origin. |
| Scopes | Update 1: none. Update 2: `read_orders` (required) + `write_discounts` (optional scope, requested only when a merchant turns on the advertiser role). No `read_all_orders`, no `read_customers`. |
| Protected customer data | Level 1 only (orders without name, email, phone, address). Webhooks use `include_fields` so PII never reaches us. |
| Unique codes | Pre-generated pool per offer on the advertiser store (one code discount, `usageLimit: 1` per code, codes added via `discountRedeemCodeBulkAdd`). Claim pops a code from our DB pool. Zero Shopify calls at claim time. |
| Code format | `SP` + 8 Crockford base32 chars (optional 2 to 6 char advertiser prefix): `GLOW-SP7K3M9QXR`. |
| Redemption truth | Advertiser `orders/create` + `orders/paid` + `orders/cancelled` + `refunds/create` webhooks, matched on discount code against `t_issued_code`. |
| Claim truth (host) | Host `orders/create` webhook confirms the order behind the portal `pid` exists. Only verified claims earn. |
| Competitor rule | Same-category brands hidden by default; opt-in allowed, then always ranked last. Brand and category blocklists. Manual approval mode. Fixes the live `+100` same-category boost. |
| Merchant on/off | `$app` shop metafield read by the Thank You extension (no network access). |
| Advertiser billing | Shopify App Pricing usage meter (`verified_redemption`), reported via App Events API. Our own monthly spend cap (App Pricing usage has no caps). Fallback: legacy Billing API usage subscription with `cappedAmount`. |
| Host payouts | Off-platform bank/UPI payouts by Shoperks (we pay merchants; never charge them off-platform). Never netted against Shopify bills. |
| Store category | Merchant picks 1 to 3 categories at onboarding (Shopify exposes no store category). |
| Retention | pg_cron daily purge: claim email, name and contact hash nulled at 12 months. |
| Release | 3 updates after v1 approval: U1 merchant controls (no scopes), U2 unique codes + verified redemptions (free), U3 pay per result. |

---

## 1. Goals and non-goals

### Goals
1. Embedded merchant dashboard: analytics, offer create/edit/validity, all host controls. Fast (Built for Shopify web vitals), 3-step onboarding a 15-year-old can finish.
2. Reliable redemption attribution: every Shoperks claim gets a unique single-use code; every order on a participating advertiser store that uses one is detected and attributed to claim, deal and host.
3. Competitor protection: hosts never show same-category brands unless they opt in; hosts can block brands and categories and approve brands; advertisers never see which host stores showed them.
4. Trust: self-serve on/off, plain "What we share" page, no buyer data leaves the store without buyer opt-in, 12-month auto-delete, host earnings visible in admin.

### Non-goals (v2)
- Orders of stores that have not installed Shoperks (impossible). WooCommerce/WordPress stores (enum kept, unused).
- Sharing buyer emails with advertisers. No "share my email with the brand" option.
- Bidding/auction ranking, ML ranking, A/B testing of banner copy.
- Ops/admin UI for Shoperks staff (moderation via SQL + Supabase dashboard in v2).
- Using the post-purchase upsell extension target (req 5.8.9 forbids third-party promotions there).
- Banner network fetches (no `network_access`).
- Multi-currency conversion. Offers only show to hosts whose order currency equals the advertiser's shop currency.

---

## 2. Phased release plan

All three ship only after v1 is approved. Each is a normal app version (`shopify app deploy`) plus edge function and site deploys.

### Update 1: "Merchant controls" (target review: fast; no new scopes, no PCD, no pricing change)
- `embedded = true`, App Bridge, managed install, token exchange with expiring offline tokens. Scopes stay `""`.
- Embedded SPA: Home (status + 3 numbers), Onboarding wizard, Brands (approve/block), Settings (on/off, same-category opt-in, category blocklist, max offers), "What we share" page, Help.
- Host analytics: impressions, clicks, claims, claim rate (from existing events).
- `/offers` rewrite: competitor rule, host blocklists, approval mode, fairness ranking, serve logging. `/claim`: one claim per order, host attribution.
- Extension tweaks: reads `$app:shoperks/config` shop metafield (on/off), neutral gift icon instead of the Shoperks badge (removes "self-promotion" risk, req 5.6.3), preview ping (`/px?preview=1`) to detect block placement, px no longer sends amount/currency/code.
- 12-month purge job (pg_cron), webhook dedupe table, `app/uninstalled` + `app/scopes_update` webhooks.
- Why it passes: no scopes means no data-access review and no PCD request; embedded checks are automated (session tokens). Adds merchant control over promotional content, which directly supports req 5.6.2.

### Update 2: "Unique codes and verified redemptions" (still free)
- Scopes: `read_orders` (required), `write_discounts` (optional, requested in-app when a merchant enables "Promote my brand").
- Protected customer data Level 1 request with reasons (Section 4.4).
- Advertiser role: brand profile, offer CRUD with validity, pause/resume/end, code pool status. First offer per brand goes to `pending_review` (Shoperks approves in SQL within 24h).
- Code pools via `discountCodeBasicCreate` + `discountRedeemCodeBulkAdd`; claim returns a unique code (`fn_claim_offer`).
- Order webhooks (`orders/create`, `orders/paid`, `orders/cancelled`, `refunds/create`) with `include_fields`; redemption matching; host claim verification; hourly reconcile.
- Advertiser analytics (serves, claims, redemptions, redeemed GMV); host analytics adds verified claims and redemptions.
- Why it passes: two narrowly justified scopes, Level 1 only, no pricing change. Each scope maps to one visible feature reviewers can test.

### Update 3: "Pay per result"
- Shopify App Pricing plan "Free to host, pay per redemption" ($0 base + usage meter). Usage event per confirmed redemption after a 7-day hold, reversal events for cancellations/full refunds within 30 days.
- Advertiser monthly spend cap (stops serving at cap), spend page.
- Host earnings ledger (per verified claim), earnings page, payout details form, monthly payouts (manual via RazorpayX/bank in U3).
- Listing: pricing section updated; copy reviewed against rules in Section 4.6.
- Why separate: billing review is the most rejection-prone step (req 1.2.x); isolating it keeps U1/U2 fast and lets the founder see real redemption volume before pricing.

---

## 3. Architecture

```
                           Shopify admin (iframe)
                    ┌────────────────────────────────────┐
 Merchant ─────────▶│ shoperks.in/app  (Vercel static)   │
                    │  Preact SPA + app-bridge.js +      │
                    │  polaris.js web components         │
                    └──────────────┬─────────────────────┘
                                   │ fetch /api/admin/*  (same origin; App Bridge adds ID token)
                                   ▼
                    Vercel rewrite ──▶ Supabase edge fn `admin`
                                         ├─ verify ID token (HS256, aud, exp, nbf, iss/dest)
                                         ├─ token exchange (expiring=1) ─▶ Shopify OAuth endpoint
                                         ├─ GraphQL Admin API (metafieldsSet, discounts, shop)
                                         └─ Postgres (service role, RLS deny-all)

 Buyer checkout ─▶ Thank You page ─▶ Perks Banner (checkout UI ext, NO network access)
                                       ├─ reads $app shop metafield (on/off)
                                       ├─ <s-image src=/api/px?shop&order>  (impression beacon)
                                       └─ <s-link href=shoperks.in/rewards?shop&order&amount&currency>
                                                     │
                                                     ▼
                                     rewards.html ─▶ edge fn `api`
                                       /ingest  /offers  /track  /claim  /px

 Shopify webhooks ─▶ edge fn `webhooks` (HMAC) ─▶ t_webhook_receipt ─▶ process
   orders/create|paid|cancelled, refunds/create, app/uninstalled, app/scopes_update
 Compliance webhooks ─▶ edge fn `gdpr` (existing, extended)

 pg_cron ─┬─ SQL jobs: purge (daily), metrics rollup (10 min)
          └─ pg_net ─▶ edge fn `jobs`: token keepalive, webhook retry, code pool refill,
                       order reconcile, billing send, earnings mature

 Shopify App Pricing ◀── App Events API (usage events) ◀── jobs/billing_send   [U3]
 RazorpayX / bank   ◀── manual payout run (ops)                                [U3]
```

### Components
| Component | Path | New/changed | Update |
|---|---|---|---|
| App config | `shopify-app/shopify.app.shoperks.toml` | `embedded=true`, `application_url=https://www.shoperks.in/app`, scopes, webhooks with `include_fields` | U1, U2 |
| Thank You extension | `shopify-app/extensions/thank-you-perks/` | metafield on/off, gift icon, preview ping, slimmer px | U1 |
| Embedded SPA | `portal-site/app/` (source `admin-ui/`, built with esbuild) | new | U1+ |
| Vercel config | `shoperks-website` repo `vercel.json` | rewrite `/api/admin/:path*` to `https://uaokecumrzewyrtxzxov.supabase.co/functions/v1/admin/:path*`; `/app` SPA fallback | U1 |
| `admin` edge fn | `supabase/functions/admin/` | new | U1+ |
| `webhooks` edge fn | `supabase/functions/webhooks/` | new | U1 (app/*), U2 (orders) |
| `jobs` edge fn | `supabase/functions/jobs/` | new | U1+ |
| `api` edge fn | `supabase/functions/api/` | `/offers` rewrite, `/claim` v2, `/px` preview | U1, U2 |
| `gdpr` edge fn | `supabase/functions/gdpr/` | shop/redact deletes tokens, settings, payout account | U1 |
| Shared lib | `supabase/functions/_shared/` | `hmac.ts`, `idtoken.ts`, `tokens.ts` (exchange, refresh, crypto), `shopify.ts` (GraphQL client, cost-aware retry), `db.ts` | U1 |
| Portal | `portal-site/rewards.html` | require pid, show "already claimed" state, unique code | U1, U2 |

### Auth details (where OAuth/token exchange lives)
1. Install: Shopify managed installation (scopes from toml). No OAuth redirect code. Satisfies req 2.3.1 to 2.3.4 because Shopify handles consent before our UI loads.
2. SPA loads in the admin iframe. `app-bridge.js` is the first script in `<head>` with `<meta name="shopify-api-key" content="f8fa...">` (req 2.2.3). Every `fetch('/api/admin/...')` is same-origin, so App Bridge's fetch interceptor attaches the ID token automatically. No cookies, no localStorage (req 1.1.1).
3. `admin` fn verifies the ID token: HS256 with `SHOPIFY_API_SECRET`, `exp` future, `nbf` past, `aud == client_id`, hostname of `iss` equals hostname of `dest`. Shop = `dest` host. Reject 401 otherwise.
4. Token: if `app_private.shop_token` missing, scopes changed, or access token expired with an active request, run token exchange (`grant_type=urn:ietf:params:oauth:grant-type:token-exchange`, `subject_token=<ID token>`, `requested_token_type=...offline-access-token`, `expiring=1`). Store access (1 h) + refresh (90 d) tokens encrypted (AES-256-GCM, key `TOKEN_ENC_KEY` edge secret, random 12-byte IV prefixed to ciphertext).
5. Background (webhooks, jobs): use stored token; if expiring within 5 min, refresh with refresh token under the lease `app_private.fn_try_token_lease` (prevents concurrent exchange+refresh, which Shopify says invalidates each other). Losers wait 1 s and re-read.
6. Keepalive job refreshes any token unused for 60 days. `app/uninstalled` deletes the token row.

### Performance budget (Built for Shopify 2.1: LCP <= 2.5 s, CLS <= 0.1, INP <= 200 ms at p75)
- SPA JS <= 60 KB gzip, no UI framework besides Preact; Polaris web components from Shopify CDN (cached across apps).
- One request on first paint: `GET /api/admin/bootstrap` returns shop, settings, onboarding state, 30-day summary. Target p75 < 400 ms (Mumbai region, Supabase Pro required).
- Dashboards read only `t_daily_metrics` (rollup), never raw events.
- Skeleton layout with fixed heights (CLS). Optimistic toggles (INP).

---

## 4. Shopify compliance

Every rule relied on, with source. Requirements page: https://shopify.dev/docs/apps/launch/shopify-app-store/app-store-requirements

| # | Rule (paraphrased) | How v2 complies |
|---|---|---|
| 1.1.1 | Embedded apps must use session tokens, work without third-party cookies/local storage | ID token on every call; no cookies/localStorage |
| 1.1.6 | Marketplaces must be sales channels | We sell nothing; portal hands out coupons for checkout on the brand's own Shopify store. Low risk; mention in review notes |
| 1.2, 1.2.1 | All app charges via Shopify App Pricing or Billing API; off-platform billing not allowed | Advertiser charges only via App Pricing usage meter. We never invoice merchants |
| 1.2.3 | Merchants can change plan without support | Single plan; spend cap self-serve |
| 2.2.2 | Consistent embedded experience; off-platform features integrated into admin | Entire dashboard embedded |
| 2.2.3 | Latest App Bridge loaded first | `app-bridge.js` first script |
| 2.2.4 | New public apps use GraphQL Admin API only | All Admin calls GraphQL |
| 2.3.1 to 2.3.4 | OAuth immediately on install/reinstall, then redirect to app UI, never ask for shop domain | Managed installation + token exchange |
| 3.1.2 | Expiring offline tokens required; non-expiring public apps delisted 2027-01-01 | `expiring=1` everywhere ([offline tokens](https://shopify.dev/docs/apps/build/authentication-authorization/access-token-types/offline-access-tokens)) |
| 3.2 | Request only necessary scopes; `read_all_orders` needs demonstrated need | Two scopes, one optional; no `read_all_orders` (webhooks are not limited to 60 days; reconcile looks back 48 h) ([60-day rule](https://shopify.dev/changelog/apps-now-need-shopify-approval-to-read-orders-older-than-60-days)) |
| 4.2.x | Pricing only in the pricing section, accurate | U3 listing |
| 5.1.5 | Data collected through a Shopify-hosted service must be returned to the merchant admin | Extension collects nothing. Hosts see their claim counts in admin. Buyer emails are collected on our own portal with consent and never sent to any merchant |
| 5.6.2 | Give merchants full control over promotional content | On/off, approval mode, brand and category blocklists, editable copy |
| 5.6.3 | No self-promotion or advertisements in checkout extensions | RISK, see 4.1. Remove Shoperks badge from banner, merchant-controlled copy framed as the store's reward |
| 5.6.6 | No countdown timers in checkout | None |
| 5.6.8 | Don't collect info already captured by checkout | Banner collects nothing |
| 5.8.9 | No third-party promotions on post-purchase upsell page | We never use the post-purchase target |
| PCD | Orders tied to a customer are protected data; Level 1 excludes name/address/phone/email; public apps need review | Request Level 1 only ([protected customer data](https://shopify.dev/docs/apps/launch/protected-customer-data)) |
| Webhooks | HMAC-SHA256 base64 of raw body with client secret in `X-Shopify-Hmac-SHA256`; 5 s total timeout; 8 retries over 4 h; dedupe with `X-Shopify-Webhook-Id` | Section 7 ([HTTPS webhooks](https://shopify.dev/docs/apps/build/webhooks/subscribe/https)) |
| BFS | LCP <= 2.5 s, CLS <= 0.1, INP <= 200 ms; Polaris look; concise onboarding | Section 3 budget ([BFS requirements](https://shopify.dev/docs/apps/launch/built-for-shopify/requirements)) |

Other sources:
- Token exchange: https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/token-exchange
- ID token validation: https://shopify.dev/docs/apps/build/authentication-authorization/session-tokens
- Managed installation: https://shopify.dev/docs/apps/build/authentication-authorization/app-installation
- `discountRedeemCodeBulkAdd` (250 codes/call, async, `write_discounts`): https://shopify.dev/docs/api/admin-graphql/latest/mutations/discountRedeemCodeBulkAdd
- `discountCodeBasicCreate`: https://shopify.dev/docs/api/admin-graphql/latest/mutations/discountCodeBasicCreate
- `usageLimit` applies per redeem code (Shopify staff answer): https://community.shopify.dev/t/scope-of-usagelimit-for-discounts-with-multiple-codes-via-discountredeemcodebulkadd/12269
- Shopify App Pricing supports usage, default for apps with no active charges; Billing API is legacy (2026-05-12): https://shopify.dev/changelog/shopify-app-pricing-charge-for-usage-recurring-subscriptions-or-both
- App Pricing usage charges (meters, App Events API, idempotency, negative reversals, "Usage caps aren't currently supported"): https://shopify.dev/docs/apps/launch/billing/shopify-app-pricing/subscription-billing/setup-usage-charges
- Legacy usage billing with `cappedAmount`: https://shopify.dev/docs/apps/launch/billing/subscription-billing/create-usage-based-subscriptions and https://shopify.dev/docs/api/admin-graphql/latest/mutations/appUsageRecordCreate
- Checkout UI extension metafields (`$app` namespace, shop owner, available to purchase targets): https://shopify.dev/docs/api/checkout-ui-extensions/2026-10/target-apis/platform-apis/metafields-api

### 4.1 Risk: partner offers on the Thank You page (5.6.3)
The heading of 5.6.3 says "Don't display self-promotion or advertisements in checkout extensions"; the body only names promoting your app, related apps, or reviews. Partner-brand offers could be read as advertisements. v1 review is the live test of this. Mitigations built into U1: (a) remove Shoperks branding from the banner (gift icon, no "Shoperks" alt text), (b) full merchant control (5.6.2), (c) copy framed as the merchant's thank-you reward, editable by the merchant. If v1 is rejected on this ground, v2 must be re-thought before any work below ships; WP order lets us stop after WP1.

### 4.2 Scopes and justification text (for the Dev Dashboard request)
- `read_orders`: "Confirms that a Shoperks reward was claimed from a real order on your store, and detects when a Shoperks coupon is used on your store so you only pay for real results. We read order id, totals, currency, discount codes and payment status only."
- `write_discounts` (optional): "Creates single-use coupon codes for the offer you publish, so each customer gets their own code and you can see exactly which orders came from Shoperks."
- Not requested: `read_all_orders`, `read_customers`, `read_products`, `write_orders`. Shop name/currency/timezone are readable without scopes. Writing an app-owned `$app` shop metafield is expected to need no scope (verify in WP0).

### 4.3 Avoiding Level 2
We never request name/email/phone/address fields. Webhook subscriptions set `include_fields = ["id","admin_graphql_api_id","created_at","currency","total_price","current_total_price","financial_status","cancelled_at","discount_codes"]` (refunds: `["id","order_id","created_at","transactions"]`). Buyer email for claims is collected by our portal with explicit consent, not from Shopify.

### 4.4 Level 1 obligations and where they are met
Minimise data (include_fields), inform merchants ("What we share" page), purpose limitation (privacy policy), retention (Section 5 purge), encryption at rest (Supabase disk encryption + app-level AES-GCM for tokens/payout details) and in transit (TLS), merchant privacy agreement (Terms page, link in onboarding).

### 4.5 Billing design
- Advertisers (U3): App Pricing plan "Free to host, pay per redemption": $0 base + meter `verified_redemption` (fixed price per event; price is an open question). Event sent by `jobs/billing_send` with `idempotency_key = red:<redemption_id>`; reversal `rev:<redemption_id>` with negative value. Since App Pricing has no caps, `t_advertiser_budget.monthly_cap_usd` is enforced by us: offers stop being served when month-to-date spend + pending >= cap; dashboard shows cap and spend; cap editable self-serve.
- The App Events endpoint is under `/app/unstable/events` in the docs today. WP12 starts with a 1-day spike; if not usable for a public app, fall back to legacy `appSubscriptionCreate` with `appUsagePricingDetails.cappedAmount` + `appUsageRecordCreate(idempotencyKey)`, which Shopify still supports.
- Hosts are never charged. Host earnings are paid by Shoperks (outgoing money), so Shopify billing rules do not apply to them; they are never netted against the merchant's Shopify bill and never use negative usage events.

### 4.6 Host payouts and listing copy rules
- Payout: merchant enters legal name, PAN (India) and bank account or UPI in the embedded Earnings page; encrypted at rest; monthly payout when available balance >= threshold (open question, default INR 1,000); U3 runs payouts manually via RazorpayX, automation later. Earnings become available 30 days after the verified claim (fraud and refund window).
- Listing copy: say "Earn a reward for every verified claim from your store" only in the description, no amounts outside the pricing section (4.2.3), no "get paid outside Shopify" or bank wording. Never mention charges outside Shopify. Pricing section: "Free to install and host offers. Brands pay per redeemed coupon, billed by Shopify."
- Unverified items to confirm with Shopify Partner Support before U3 (not founder decisions): whether paying merchants cash rewards needs any Partner Program disclosure.

---

## 5. Data model changes

Draft SQL (apply in order, all additive):
| File | Contents | Feature live in |
|---|---|---|
| `001_shop_auth.sql` | extend `t_shop_install` (shop profile, categories, onboarding, block_seen_at), `app_private.shop_token`, lease fn, `t_webhook_receipt` | U1 |
| `002_categories_host_controls.sql` | `t_category` (27 codes), brand categories/shop link/review status, `t_host_settings`, `t_host_brand_rule`, `t_host_category_block`, `t_event_log.host_shop_id`, `t_offer_serve` | U1 |
| `003_offers_codes.sql` | offer fields on `t_partner_deal`, `t_issued_code`, `t_code_import_job`, claim fields + one-claim-per-order index on `t_coupon_allocation` | U2 (schema can land in U1) |
| `004_orders_redemptions.sql` | `t_host_order`, `t_redemption` | U2 |
| `005_ledger_billing_payouts.sql` | `t_ledger_entry`, `t_billing_event`, `app_private.payout_account`, `t_payout`, `t_advertiser_budget` | U3 |
| `006_claim_and_metrics.sql` | `fn_claim_offer`, `t_daily_metrics`, `fn_refresh_daily_metrics` | U1 (metrics), U2 (claim) |
| `007_retention_cron.sql` | `pg_cron`, `pg_net`, `fn_purge_expired_contacts`, schedules, job templates | U1 |

Rules: RLS enabled with no policies on every public table (deny-by-default; only service role from edge functions). Secrets live in `app_private` (not exposed to PostgREST; privileges revoked). Recommendation: apply all 7 files together at U1 (schema ahead of features is harmless; `fn_refresh_daily_metrics` references `t_redemption`, so 004 must exist before 006). Note: the one-claim-per-order index changes v1 behaviour (a second claim on the same order would 500 in the v1 `api`), so apply it together with the U1 `api` deploy.

---

## 6. API contract

All JSON. Errors: `{ "error": "<code>" }` with 4xx/5xx.

### 6.1 Admin API (`/api/admin/*` on shoperks.in, rewritten to edge fn `admin`)
Auth: `Authorization: Bearer <Shopify ID token>` (App Bridge adds it). 401 `invalid_session` triggers App Bridge re-auth. Shop is always derived from the token, never from the body.

| Method | Path | Request | Response | Update |
|---|---|---|---|---|
| GET | `/bootstrap` | | `{shop:{domain,name,currency,timezone}, roles:{host:true,advertiser:bool}, onboarding:{step,blockSeen:bool}, settings:HostSettings, summary30d:Metrics, scopes:{granted:[],missing:[]}}` | U1 |
| POST | `/onboarding/category` | `{categories:["beauty_skincare"]}` (1..3) | `{ok:true, step:2}` | U1 |
| POST | `/onboarding/complete` | | `{ok:true, step:3}` | U1 |
| GET | `/categories` | | `[{code,label}]` (cacheable 1 day) | U1 |
| GET | `/host/settings` | | `HostSettings = {offersEnabled, allowSameCategory, approvalMode:"auto"\|"manual", maxOffers, blockedCategories:[]}` | U1 |
| PUT | `/host/settings` | partial `HostSettings` | `HostSettings`; writes `$app:shoperks/config` metafield `{enabled}` when `offersEnabled` changes | U1 |
| GET | `/host/brands?filter=all\|allowed\|blocked\|same_category` | | `[{brandId,name,logo,tagline,categories,sameCategory:bool,rule:"allow"\|"block"\|null,visible:bool,reason?}]` | U1 |
| PUT | `/host/brands/:brandId` | `{rule:"allow"\|"block"\|null}` | `{brandId,rule,visible}` | U1 |
| GET | `/metrics?role=host\|advertiser&from=YYYY-MM-DD&to=YYYY-MM-DD&groupBy=day\|brand\|deal` | | `{totals:Metrics, rows:[{key, ...Metrics}], tz}` | U1 (host), U2 (advertiser) |
| POST | `/advertiser/enable` | | `{needsScopes:["write_discounts"]}` (SPA then calls `shopify.scopes.request`) or `{ok:true}` | U2 |
| GET/PUT | `/advertiser/brand` | `{name,tagline,logo,website,supportEmail,categories[]}` | `Brand` with `reviewStatus` | U2 |
| GET | `/advertiser/offers` | | `[Offer]` with `pool:{available,assigned,redeemed}` | U2 |
| POST | `/advertiser/offers` | `{title,description,image?,discountType,discountValue,redeemMinSubtotal,showMinHostOrder,startsAt,endsAt,validTill,maxClaims,codePrefix?,combinesWith?}` | `Offer` (status `pending_review` for first offer, else `live`); kicks off pool creation | U2 |
| PATCH | `/advertiser/offers/:id` | any of above | `Offer`. Changing discountType/value/redeemMinSubtotal creates a new version (Section 7.3); title/description/image/endsAt/maxClaims and extending validTill are in place | U2 |
| POST | `/advertiser/offers/:id/pause` \| `/resume` \| `/end` | | `Offer` | U2 |
| GET/PUT | `/advertiser/budget` | `{monthlyCapUsd}` | `{monthlyCapUsd, spentMtd, pendingMtd}` | U3 |
| GET | `/earnings` | | `{pending, available, paid, currency, entries:[...] }` | U3 |
| GET/PUT | `/payout-account` | `{method, legalName, pan, accountNumber, ifsc \| upiId \| paypalEmail}` | `{method, displayHint, verified}` (never returns full details) | U3 |
| GET | `/payouts` | | `[{id,amount,currency,period,status,paidAt}]` | U3 |

### 6.2 Public portal API (edge fn `api`, unauthenticated, CORS `*`)
| Method | Path | Change |
|---|---|---|
| GET | `/px?shop&order[&preview=1]` | U1: amount/currency/code no longer required. `preview=1` (or order missing/0) sets `t_shop_install.block_seen_at`, logs nothing else. Real order: ingest + one impression per order with `host_shop_id`. Always 302 to icon |
| POST | `/ingest` | U1: also accepts no amount; sets host attribution |
| GET | `/offers?pid=` | U1: pid required; host derived from `t_order_ingest_log.store_identifier`; returns `[]` with `reason` (`host_unknown`, `host_disabled`, `no_eligible`) when nothing to show; logs `t_offer_serve`; response adds `claimed:{dealId,code}` when the order already claimed |
| POST | `/claim` | U1: pid required, one claim per order, host attribution (via `fn_allocate_coupon` patch or `fn_claim_offer` with shared codes). U2: unique code. New error codes `already_claimed` (409, includes existing claim) and `pid_required` (400) |
| POST | `/track` | U1: stamps `host_shop_id` from pid |

### 6.3 Webhooks (edge fn `webhooks`, HMAC)
`POST /functions/v1/webhooks` for topics `app/uninstalled`, `app/scopes_update` (U1), `orders/create`, `orders/paid`, `orders/cancelled`, `refunds/create` (U2). 200 on success or duplicate, 401 bad HMAC, 500 only if the receipt could not be persisted.

### 6.4 Jobs (edge fn `jobs`)
`POST /functions/v1/jobs/<name>` with header `x-jobs-secret` (Vault secret, constant-time compare). Names in `007_retention_cron.sql`.

---

## 7. Algorithms

### 7.1 Offer selection (`GET /offers`)

```
input: pid
order  := ingest_log[pid]                       -- host shop domain, order id, amount?, currency?
host   := shop_install[order.store_identifier]
if host is null or host.uninstalled_at: return [] reason=host_unknown
s      := host_settings[host.id] (defaults if missing)
if not s.offers_enabled: return [] reason=host_disabled
if allocation exists for pid: include claimed={dealId, code}

hostOrder := t_host_order[pid] (U2, authoritative) else order (URL values)
amount, currency := hostOrder.total_price/currency, else order.amount/currency (may be null)
hostCats := host.categories
blockedCats := host_category_block[host.id]
rules := host_brand_rule[host.id]  (brand_id -> allow|block)

candidates := deals d join brands b where
   d.status = 'live' and d.is_active and b.is_active and b.review_status = 'approved'
   and now() between d.start_time and d.end_time
   and d.valid_till > now() + 3 days                   -- buyer has time to use it
   and d.allocated_count < d.max_allocations
   and (d.code_mode = 'shared' or available_codes(d) > 0)
   and (b.shop_id is null or (b.shop_id != host.id and advertiser_installed(b.shop_id)))
   and budget_ok(b.shop_id)                              -- U3; true before
   and (b.is_demo = false or host is a dev store)        -- demo deals never reach real buyers

eligible := []
for d in candidates:
   if rules[d.brand] == 'block': continue
   if s.approval_mode == 'manual' and rules[d.brand] != 'allow': continue
   if b.categories ∩ blockedCats ≠ ∅: continue
   if b.currency known and currency known and b.currency != currency: continue
   if amount known and d.min_order_amount > amount: continue    -- targeting threshold, same currency only
   same := (b.categories ∩ hostCats ≠ ∅)
   if same and not s.allow_same_category: continue
   if b.categories = ∅: continue                         -- uncategorised brands are never shown (cannot prove non-competitor)
   d.tier := same ? 1 : 0
   eligible += d

score(d):
   claimRate   := (claims_30d(d) + 1) / (serves_30d(d) + 20)        -- Bayesian, prior 5%
   redeemRate  := (redemptions_90d(d) + 1) / (claims_90d(d) + 4)    -- U2; = 1 in U1
   base        := claimRate * (0.5 + redeemRate)
   if serves_30d(d) < 200: base := max(base, 0.05 * (0.5 + redeemRate))  -- new offers get exposure
   u           := hash32(pid || ':' || d.id) / 2^32                     -- deterministic per order
   return base * (0.85 + 0.30 * u)                                       -- ±15% rotation for fairness

sort eligible by (tier asc, score desc, serves_24h(d) asc, d.id asc)
dedupe: keep the first deal per brand
take s.max_offers
insert t_offer_serve (pid, deal, host, position) on conflict do nothing
return offers
```
Metrics used by `score` come from `t_daily_metrics` (one query per request, cached 60 s in the function instance).

Test cases (fixtures: host H cats {beauty_skincare}; brands A {fashion_apparel}, B {beauty_skincare}, C {beauty_makeup, gifts}, D {} uncategorised; one live deal each unless stated):
1. Defaults: returns A, C. B hidden (same category). D hidden (no category).
2. `allow_same_category=true`: returns A, C, then B last even if B has the highest score.
3. Host blocks brand C: returns A.
4. Host blocks category `gifts`: C hidden (any overlap blocks).
5. `approval_mode=manual`, rule allow only for C: returns C.
6. `offers_enabled=false`: `[]`, reason `host_disabled`.
7. pid of a shop not installed: `[]`, reason `host_unknown`.
8. Deal with `max_allocations` reached, or unique-code pool empty: excluded.
9. Deal `valid_till` in 2 days: excluded.
10. Host order 499 INR, deal `min_order_amount` 500 INR: excluded. Same deal for a USD order: currency mismatch excludes it regardless of amount.
11. Host is also advertiser brand A: A never shown on its own store.
12. Two deals from brand A: only the higher-scoring one is shown.
13. Same pid requested twice: identical order and identical serve rows (deterministic jitter, idempotent insert).
14. Two deals with identical stats: order flips across different pids (rotation), stable for the same pid.
15. New deal with 0 serves vs mature deal at 2% claim rate: new deal ranks above (exploration floor 5%).
16. Order already claimed: response includes `claimed` with the same code.

### 7.2 Claim (`POST /claim`)
```
validate dealId, email, consent==true, pid non-empty
host := host of pid (as above); if host unknown -> 404 deal_not_available
deal must be in the eligible set for this pid (re-run eligibility for that one deal) else 409 not_available
row := fn_claim_offer(dealId, pid, host.id, sha256(lower(email)), email, name)
  -- order already claimed for another deal -> already_claimed (409) with that code
  -- same contact+deal -> same code (idempotent)
  -- unique mode: pop available code FOR UPDATE SKIP LOCKED; none -> sold_out
  -- concurrent duplicate -> unique_violation handler re-reads winner
if pool available for deal < low watermark: enqueue refill (insert job row; jobs picks it up)
return {code, title, brand, validTill}
```

### 7.3 Code pool lifecycle (U2)
```
on offer approved/live (or version created):
  codes := generate N = min(pool_target, max_claims) codes: prefix? + 'SP' + 8 chars of Crockford base32 from crypto.getRandomValues
  insert into t_issued_code status='pending_import' (retry generation on unique conflict)
  if no shopify_discount_gid:
     discountCodeBasicCreate(title "Shoperks: <title> v<version>", code=codes[0], startsAt=now, endsAt=validTill,
        usageLimit=1, appliesOncePerCustomer=true, customerSelection all, customerGets value + items all,
        minimumRequirement subtotal >= redeem_min_subtotal, combinesWith)
     store gid; mark codes[0] available
  for chunk of 250 remaining: discountRedeemCodeBulkAdd(discountId, chunk) -> bulk_creation_gid, job running

jobs/code_pool_refill (every 10 min):
  for running jobs: query discountRedeemCodeBulkCreation(id){done importedCount failedCount codes(first:250){nodes{code errors{message}}}}
     when done: imported -> available, failed -> status failed (regenerate next run)
  for live unique deals where available < max(pool_low_watermark, 3 * claims_last_24h) and allocated_count + available < max_allocations:
     create next batch (<= 1000 per run per deal)
  GraphQL cost: respect extensions.cost.throttleStatus; back off when currentlyAvailable < requestedQueryCost

edits:
  value/type/min subtotal change -> new deal row version+1 (new discount, new pool), old deal status ended,
     replaced_by_deal_id set; already assigned codes keep old terms until validTill
  extend validTill/endsAt -> discountCodeBasicUpdate endsAt on the same discount
  shorten validTill -> only allowed if no codes assigned; otherwise create new version
pause -> stop serving only. end -> stop serving, delete unassigned codes (discountCodeRedeemCodeBulkDelete), mark void.
advertiser uninstall -> brand inactive, offers stop serving; assigned codes stay valid on their store.
```
Why pool over create-on-claim: claim latency stays at one DB round trip (no Admin API call, no dependence on a valid token or Shopify rate limits at the buyer's moment), bulk add is async anyway (cannot be done inline), and 250-per-call batching keeps API cost low. Shopify limits a shop to 20M codes total, far above our needs.

### 7.4 Order ingestion and redemption matching (U2)
```
POST /webhooks:
  raw := body bytes
  if not timingSafeEqual(base64(HMAC_SHA256(SHOPIFY_API_SECRET, raw)), header X-Shopify-Hmac-SHA256): 401
  id := X-Shopify-Webhook-Id; topic := X-Shopify-Topic; shop := X-Shopify-Shop-Domain
  insert t_webhook_receipt(id, shop, topic, body) on conflict do nothing
  if conflict and existing.status == 'processed': return 200       -- duplicate delivery
  try process(topic, shop, body) within 3 s budget; mark processed
  except: mark failed, attempts++ ; still return 200 (jobs/webhook_retry reprocesses, max 10 attempts)
  return 200

process orders/create | orders/paid:
  s := shop_install[shop]; if none or uninstalled: ignore
  order_id := body.id; pid := publicId('shopify', order_id, shop)
  -- (a) host side
  upsert t_host_order(s.id, order_id, pid, total_price, currency, financial_status, created_at, cancelled_at)
  update t_coupon_allocation set verified_at = now() where order_public_id = pid and host_shop_id = s.id and verified_at is null
  -- (b) advertiser side
  for dc in body.discount_codes:
     c := t_issued_code where code_norm = upper(trim(dc.code)) and advertiser_shop_id = s.id
     if none: continue                                       -- not a Shoperks code
     alloc := allocation c.allocation_id (may be null if the code leaked unclaimed; record with allocation null, flag)
     insert t_redemption(issued_code_id=c.id, allocation_id, deal_id, advertiser_shop_id=s.id,
            host_shop_id=alloc.host_shop_id, order_id, order_total=current_total_price, discount_amount=dc.amount,
            currency, order_created_at=created_at, status='pending')
       on conflict (issued_code_id) do update set ... where same order_id   -- orders/paid after orders/create
     if financial_status in (paid, partially_paid, partially_refunded) : status := 'confirmed', confirmed_at := now() (if was pending)
     update t_issued_code set status='redeemed', redeemed_at; allocation.status='redeemed'
     insert t_event_log('redemption', brand, deal, alloc.order_public_id, host)

process orders/cancelled:
  update t_host_order cancelled_at
  for redemptions on (shop, order_id) with status != reversed: status='reversed', reason='cancelled'
     (U3) if billed and within 30 days of confirmed_at: queue reversal billing event
  (U3) host earnings for allocation whose pid = this order (host side) not yet paid: insert host_earning_reversal

process refunds/create:
  order := t_host_order / t_redemption by body.order_id
  refunded += sum(transactions where kind='refund' and status='success').amount
  if refunded >= order_total - 0.01: treat as full refund -> same as cancelled with reason refunded_full
  else: record refunded_amount only (partial refunds do not reverse; fee is per redemption, not per amount)

jobs/reconcile_orders (hourly):
  for shops with assigned-but-unredeemed codes or unverified claims in last 48 h:
     GraphQL orders(query:"updated_at:>=<last_run - 10m>", first:100){ id createdAt displayFinancialStatus cancelledAt
        currentTotalPriceSet discountCodes totalPriceSet } -> run same process() (idempotent)
```
How a code is tied to a claim: `t_issued_code.allocation_id` is set atomically in `fn_claim_offer`; `t_coupon_allocation.issued_code_id` points back; codes are single-use (`usageLimit: 1`) and globally unique (`uq_issued_code_norm`), so one advertiser order maps to exactly one claim, one deal and one host.

Order-id assumption (verify in WP0): the Thank You extension's `orderConfirmation.order.id` numeric part equals the Admin order id in webhooks. If not, map via the order `confirmation_number` (would need to be added to include_fields) instead.

### 7.5 Money (U3)
- Host earning: on claim verification, insert `host_earning` (rate per verified claim, status pending, available_at = verified_at + 30 days). Reversal if the host order is cancelled/fully refunded before available_at. Fraud guards: one claim per order, claim must be verified by the host's own order webhook, earnings capped per host per day at 3x their 30-day verified claim average (excess held for review).
- Advertiser charge: redemption confirmed and 7 days old and not reversed -> insert `advertiser_charge` + `t_billing_event` (queued). Reversal after billing within 30 days -> negative event.

---

## 8. Metrics (one definition, both dashboards)

All counts come from `t_daily_metrics` (UTC day rows, refreshed every 10 min). Host view filters `host_shop_id = me`; advertiser view filters `brand_id = my brand`. Same rows, so a claim seen by a host and by an advertiser is the same number. Day buckets are shown in UTC with the label "UTC" (ranges are identical for both parties; open question only if the founder wants IST).

| Metric | Definition | Source |
|---|---|---|
| Impressions | Distinct orders whose Thank You banner loaded (first `/px` per order with a real order id) | `t_event_log` impression |
| Clicks | Distinct orders that opened the rewards portal | `t_event_log` portal_view (the duplicate `click` event the portal sends is ignored) |
| Offer views (serves) | Distinct (order, deal) pairs shown in the portal | `t_offer_serve` |
| Claims | Coupons revealed (allocations), by claim date | `t_coupon_allocation` |
| Verified claims | Claims whose host order was confirmed by the host's order webhook | `verified_at` not null |
| Redemptions | Advertiser orders using a Shoperks code with status confirmed (paid), by order date | `t_redemption` |
| Reversed | Redemptions later cancelled or fully refunded | `t_redemption` |
| Redeemed GMV | Sum of `current_total_price` of confirmed redemptions (advertiser currency) | `t_redemption` |
| Click rate (host) | Clicks / Impressions | |
| Claim rate | Host: Claims / Clicks. Advertiser: Claims / Serves | |
| Redemption rate | Redemptions / Claims for the same date range (label: "by claim date cohort" on the deal page, computed from allocations joined to redemptions) | |
| Earnings (host) | Sum of host ledger entries (earning minus reversal), split pending / available / paid | `t_ledger_entry` (U3) |
| Spend (advertiser) | Sum of advertiser_charge minus reversals, month to date and range | `t_ledger_entry` (U3) |

Privacy rule for dashboards: advertisers see host data only aggregated across hosts, broken down by host category, never host names or domains (competitor protection). Hosts see per-brand numbers for brands shown on their own store.

---

## 9. Onboarding (15-year-old test)

Three screens, one decision each, progress dots, every screen has a "Skip for now".
1. "What does your store sell?" Category tiles with icons (pick up to 3). Copy: "We never show brands that sell the same things as you."
2. "Turn on your thank-you reward." One button opens the checkout editor on the Thank You page (deep link `https://admin.shopify.com/store/<handle>/settings/checkout/editor?page=thank-you&context=apps`; exact params verified in WP0) with a 15-second looping GIF. The screen polls `/bootstrap` every 5 s and turns green when `block_seen_at` is set by the editor preview ping.
3. "You're live." Shows the banner preview, link to Brands ("choose who can appear"), link to What we share.
Advertiser onboarding (U2) is separate, behind "Promote my brand" on Home: brand details, first offer form with live coupon preview, scope request, "We'll review your first offer within 24 hours".

"What we share" page content (static, in SPA): what the banner sends (store domain, order number, order total and currency when the buyer clicks), what we read from Shopify (U2: order id, totals, discount codes, payment status, never names/emails/addresses), what buyers give us (email only after ticking consent, to deliver their coupon), what other brands see (only totals, never your store name or your customers), deletion (claim contacts deleted after 12 months, uninstall + 48 h shop redact deletes your data).

---

## 10. Work packages

Legend: P = can run in parallel with the listed WPs.

### WP0 Platform spikes (dev store only) [U1, P: WP1, WP5a]
Goal: settle 5 unknowns before building. Areas: scratch app on dev store, findings appended to `docs/v2/SPIKES.md`.
Acceptance: written yes/no with evidence for: (1) `$app` shop metafield written via `metafieldsSet` with scopes `""` and read in the Thank You extension via `appMetafields`; (2) extension `orderConfirmation.order.id` numeric part equals webhook `id` (needs a dev-only `read_orders` test app); (3) checkout editor deep link that opens the Thank You page; (4) `shopify.scopes.request` works for optional `write_discounts` in an embedded app; (5) App Events API usable by a public app (auth, non-unstable path).

### WP1 Database migrations [U1, P: WP0, WP3]
Goal: turn `migrations_v2_draft/*.sql` into final migrations; test on a Supabase branch or local stack (never prod).
Acceptance: all 7 files apply cleanly in order on a copy of the prod schema; v1 `api` still passes a smoke test (ingest, offers, claim) on the branch; `get_advisors` shows no new RLS warnings; `fn_claim_offer` concurrency test (50 parallel claims, pool of 10) yields exactly 10 ok + 40 sold_out, no duplicate codes.

### WP2 Auth, shop lifecycle, shared lib [U1, depends WP1, P: WP3]
Goal: `_shared/` (idtoken, hmac, tokens, shopify client), `admin` fn skeleton with `/bootstrap`, `webhooks` fn with `app/uninstalled` + `app/scopes_update`, `jobs` fn with `token_keepalive` + `webhook_retry`, toml `embedded=true`.
Acceptance: unit tests for ID token validation (bad sig, expired, wrong aud, iss/dest mismatch all 401); token stored encrypted (DB value not plaintext); concurrent refresh test uses one lease; uninstall deletes token and stops serving offers; duplicate webhook id processed once; bad HMAC 401.

### WP3 Embedded SPA shell [U1, depends WP2 contract (mock until ready), P: WP1, WP2, WP5]
Goal: Preact + App Bridge + Polaris web components shell, routing (Home, Onboarding, Brands, Settings, What we share, Help), bootstrap fetch, build to `portal-site/app/`, Vercel rewrite + SPA fallback.
Acceptance: loads inside admin on dev store; works in Chrome incognito; JS <= 60 KB gzip; Lighthouse in iframe LCP < 2.5 s, CLS < 0.1; no localStorage/cookie usage (grep + runtime check); Polaris components only.

### WP4 Host onboarding, controls, What we share [U1, depends WP2, WP3]
Goal: endpoints `/onboarding/*`, `/categories`, `/host/settings`, `/host/brands*`; metafield write on toggle; screens per Section 9.
Acceptance: fresh install reaches "live" in 3 screens; toggling off hides the banner on the next Thank You load (via metafield) and `/offers` returns `host_disabled`; brand/category rules reflected in `/host/brands.visible` and in `/offers` (test cases 1 to 6).

### WP5 Offer engine and extension [U1, depends WP1, P: WP2 to WP4]
Goal: rewrite `/offers` (7.1), `/claim` one-per-order with host attribution, `/px` preview + slim params, `/track` host stamp, portal `already_claimed` state; extension: metafield on/off, gift icon, preview ping, no amount/code in px.
Acceptance: all 16 test cases in 7.1 automated against a seeded test DB; extension unit tests updated (`shopify-app/test`); banner renders nothing when metafield `enabled=false`; preview in checkout editor sets `block_seen_at`; no `network_access` capability in toml.

### WP6 Metrics rollup and host analytics [U1, depends WP1, WP3, WP5]
Goal: schedule rollup, `/metrics` endpoint, Home summary + Analytics page (host).
Acceptance: fixture with known events produces exact expected numbers per Section 8; host and advertiser queries over the same fixture agree on claims and redemptions; page reads only `t_daily_metrics`.

### WP7 Retention and compliance [U1, depends WP1, P: WP2 to WP6]
Goal: `fn_purge_expired_contacts` + cron, `gdpr` shop/redact extended (tokens, settings, rules, payout account, host orders), customers/redact also nulls `contact_hash`, privacy policy text update in `portal-site/rewards-privacy.html` (draft only).
Acceptance: rows older than 12 months purged, newer untouched; shop/redact leaves no row with that shop's tokens or settings; purge job idempotent.

### WP8 Advertiser brand and offers [U2, depends WP4, WP9]
Goal: `/advertiser/*` endpoints and screens, optional scope request flow, moderation states, versioning rules (7.3).
Acceptance: merchant without `write_discounts` is prompted and can complete; first offer is `pending_review` and not served; editing value creates version 2 and old assigned codes keep working; pause/end behave as specified.

### WP9 Discount and code pool service [U2, depends WP1, WP2]
Goal: Shopify discount creation, bulk add, import job polling, refill job, end/void, cost-aware GraphQL client; `/claim` switches to `fn_claim_offer` unique mode.
Acceptance: on dev store, publishing an offer creates one discount with N codes each usable once (second use rejected at checkout); pool refills under watermark; claim p95 < 300 ms with no Admin API call; throttled responses retried with backoff.

### WP10 Order webhooks, redemption matching, claim verification [U2, depends WP2, WP9]
Goal: topics + include_fields in toml, processing per 7.4, reconcile job, PCD Level 1 request text.
Acceptance: test order on advertiser dev store with a claimed code creates one confirmed redemption tied to the claim and host; duplicate and out-of-order deliveries (paid before create) produce one row; cancellation and full refund reverse; partial refund does not; host order webhook marks claim verified; reconcile catches a webhook deliberately dropped.

### WP11 Advertiser analytics [U2, depends WP6, WP10]
Goal: advertiser dashboard (serves, claims, redemptions, GMV, by deal and by host category).
Acceptance: numbers match host-side totals on shared fixtures; no host name/domain in any advertiser response.

### WP12 Billing [U3, depends WP10]
Goal: App Pricing plan + meter config, `billing_send` job, budget cap enforcement, spend page; spike-first with legacy Billing API fallback.
Acceptance: test-mode charge appears for a confirmed redemption after hold; same redemption never billed twice (idempotency key); reversal produces negative event; offers stop serving at cap; plan visible and changeable without support.

### WP13 Host earnings and payouts [U3, depends WP10, P: WP12]
Goal: ledger writes, maturation job, earnings page, payout-account form (encrypted), payout export CSV for ops.
Acceptance: verified claim creates exactly one pending earning; cancellation before maturity reverses; payout details never returned in full; monthly export sums equal available balances.

### WP14 Listing and review packages [U1 to U3, docs only, P: all]
Goal: per update: release notes, review instructions (dev store, steps, scope justifications), screencast script, listing copy diff, privacy policy diff.
Acceptance: each package references only features in that update; listing copy passes Section 4.6 rules; no pricing outside the pricing section.

Dependency graph:
```
WP0 ─────────────────────────────┐ (informs WP4, WP5, WP8, WP10, WP12)
WP1 ─┬─ WP2 ─┬─ WP4 ─┬─ WP8 (U2)
     │       │       │
     │  WP3 ─┘       │
     ├─ WP5 ─── WP6 ─┴─ WP11 (U2)
     ├─ WP7
     └─ WP9 (U2, needs WP2) ─ WP10 ─┬─ WP12 (U3)
                                    └─ WP13 (U3)
WP14 in parallel throughout
```
U1 = WP0 to WP7 (+WP14). U2 = WP8 to WP11. U3 = WP12, WP13.

---

## 11. Open questions for the founder (short)

1. Prices: advertiser fee per redemption (USD, billed by Shopify) and host reward per verified claim (INR? USD?). The spec needs both numbers before U3. Note: paying per claim while charging per redemption means Shoperks carries the gap; alternative is host reward = share of the redemption fee. Which?
2. Payouts: comfortable with manual monthly RazorpayX/bank payouts at a INR 1,000 threshold in U3, and with collecting PAN (tax/TDS treatment needs your CA)?
3. Non-Indian merchants: limit v2 to INR stores (simplest, matches currency rule), or support USD from day one?
4. Moderation: OK that you personally approve each brand's first offer in Supabase within 24 h?

## 12. Things this spec could not verify (assigned to WP0, not the founder)
- `$app` shop metafield write needs no scope; order id equality between extension and webhook; editor deep link format; optional scope request API; App Events API stability for public apps.
- Project docs `claude/Shoperks_Feature_List_2026-11-28.md` and `claude/Shoperks_Strategy_Lessons_2026-11-23.md` could not be read from this session (no Projects tool available); the lead should diff them against Sections 1 and 10.
