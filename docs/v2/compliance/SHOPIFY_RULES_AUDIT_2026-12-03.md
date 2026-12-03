# Shoperks: Shopify rules audit (independent reality check)

Date: 2026-12-03. Auditor: independent agent, read-only. Nothing was deployed, changed or sent.
Method: every rule below was fetched today from the live Shopify page named next to it. Quotes are short (under 15 words) or paraphrased. Where a page shows no "last updated" date, that is stated. shopify.dev pages were read through a fetch tool that returns page text, so a few quotes may differ in punctuation from the page; section numbers were checked twice.

Scope: v1 (as on branch `main`: extension-only, `embedded = false`, `application_url = https://www.shoperks.in`, scopes `""`, extension `api_version = "2026-10"` as submitted (branch `v2/baseline`; `main` is stale at 2025-07), compliance webhooks only), submitted 2026-11-28 and in review. v2 (branch `v2/integration`: Update 1 embedded admin, Update 2 `read_orders`, optional `write_discounts`, order webhooks, advertiser codes, reminders, learning score, lift test).

---

## 1. Verdict

Legend: GREEN = complies on today's wording. AMBER = defensible but a reviewer or Shopify could read it against us; needs a mitigation or a question. RED = breaks a current rule as planned, or a hard deadline is missed unless acted on.

| Area | v1 (in review) | v2 (staging) |
|---|---|---|
| Partner offers in a Thank You checkout extension (App Store 5.6.3) | AMBER (high). The heading bans "advertisements" in checkout extensions. A listed precedent (Aftersell by Rokt) shows paid partner offers on the confirmation page, so it is not an automatic rejection, but it is the single biggest risk. | AMBER to RED. U2 makes it visibly a two-sided ad network (advertisers, reach, lift reports). Same rule, much easier to read against us. |
| Merchant UI and embedded experience (2.1.3, 2.2.2, 2.3.3) | AMBER (high). No merchant UI; app URL is the marketing site. | GREEN. Embedded admin, App Bridge, session tokens, token exchange. |
| API version | GREEN. Lead check: the submitted v1 (`v2/baseline`) uses `2026-10`; only the stale `main` branch says `2025-07`. | GREEN (`2026-10`). Add `owner_type` before 2027-01. |
| Tracking (image beacon `/api/px`) vs API Terms 6.3.2 | AMBER. | AMBER (same beacon, plus `sp` token on links). |
| Order context in URL params to shoperks.in | GREEN to AMBER. Goes to the developer's own service, no PII. | Same. |
| Compliance (GDPR) webhooks | GREEN (implemented, HMAC). Verify 401 on bad HMAC with current secret. | GREEN. |
| IP allowlist (public apps, enforced 2026-11-20) | AMBER. Shopify ties it to Admin API calls; v1 makes none. Unconfirmed. | RED until configured. v2 calls the Admin API from serverless hosts; no allowlist found in repo or docs. |
| Expiring offline tokens (3.1.2) | N/A (no tokens). | GREEN (implemented `expiring=1`). |
| Protected customer data Level 1 | N/A (no scopes). | AMBER. Design fits Level 1, but Shopify does not let you apply while an app is in review; the cross-merchant use must be disclosed clearly. |
| Cross-merchant use of data (API Terms 6.2.1, 6.2.8, 2.3.19, 6.2.5) | GREEN to AMBER (claim-rate pooled across hosts). | AMBER. Advertiser reports by host category = derived data from host stores given to another merchant. |
| AI/ML (API Terms 2.3.24) | GREEN to AMBER (pooled fixed formula). | GREEN to AMBER (per-advertiser, consented). |
| Emailing buyers (API Terms 6.2.6, 2.3.17, App Store 5.1.5) | GREEN (no emails sent). | AMBER (reminders; sync-to-admin question open). |
| Discount codes on the advertiser's store | N/A. | GREEN (own store, `write_discounts`, merchant opted in). |
| Billing (1.2, PPA C.2.4.1) | GREEN (free). | GREEN while free. RED if advertisers are ever charged outside Shopify Billing. Host payouts: UNKNOWN, ask Shopify. |
| Network access declarations (Dec 8 2026 / Jan 1 2027) | GREEN (checkout-only apps not in scope). | GREEN, same. Optional `allowed_navigation_hosts` worth adding. |
| Listing and submission rules (4.x, Nov 10 policy) | AMBER on 5.6.1 if the reviewer sees only demo brands / an empty portal; 4.3.8 India geography. | Same, plus "advertiser" wording in listing. |

Plain words: v1 can pass, but there are two realistic rejection reasons (5.6.3 "advertisements", and no merchant UI). v2 fixes the UI problem and adds three new ones: the IP allowlist (hard deadline already passed), the cross-merchant data story under API Terms 6.2.8, and any future off-platform billing. Nothing found makes the core idea flatly prohibited, but nothing found explicitly allows it either; get a written answer from Shopify before U2 goes in front of review.

---

## 2. Fire list (ranked by risk)

### F1. Partner offers read as "advertisements in checkout extensions" (v1 and v2)
- Rule: App Store requirement 5.6.3, heading "Don't display self-promotion or advertisements in checkout extensions." Body text only says don't promote your app, related apps, or request reviews. Related: 5.6.2 heading "Give merchants full control over promotional content". 5.8.9 (post-purchase extensions, not used by Shoperks): post-purchase app must not include ads or promotions for services outside the merchant's shop. URL: https://shopify.dev/docs/apps/launch/shopify-app-store/app-store-requirements (sections 5.6.2, 5.6.3, 5.8.9).
- Why it applies: the Thank You block is a checkout UI extension (`purchase.thank-you.block.render`). Its whole purpose is to send the buyer to another merchant's coupon. A reviewer can treat the heading ("advertisements") as the rule, regardless of the narrower body text. 5.8.9 shows Shopify's intent for the neighbouring post-purchase surface: nothing outside the merchant's shop.
- Evidence both ways: Aftersell Post Purchase Upsell (listed, by Rokt) advertises "Earn up to $0.80 per order with Rokt Thanks offers from Disney+, Nike" on the confirmation page (https://apps.shopify.com/aftersell). That is a listed precedent for paid third-party offers on the Thank You page. Against: the dedicated "Rokt Ecommerce" app page says it is "not currently available on the Shopify App Store" (https://apps.shopify.com/rokt-ecommerce); the reason is not stated. Aftersell's main function is the merchant's own upsells, and it may have a direct arrangement with Shopify.
- Mitigation: (1) keep v1 and U2 framing exactly as ROLLOUT_U2 0.1 (partner offers, merchant-chosen reward, merchant controls, off by default, no Shoperks branding); (2) 5.6.2 says merchants need "full control over promotional content": U1's on/off switch, category choice, brand/category blocklists and manual approval are the strongest argument, so show them first in the screencast; (3) never use "ad", "advertiser", "ad network", "reach", "impressions" in anything the reviewer sees (U2 schema, admin labels and terms still say "advertiser": rename in UI copy and Partner Terms); (4) send the Partner Support question Q1 below now, while v1 is in review, and do not submit U2 without a written answer.

### F2. v2: IP allowlist required for public apps (deadline passed 2026-11-20)
- Rule: "Turn on an IP allowlist by November 20, 2026 at 11:59 PM ET." Public apps without one are delisted and blocked from new installs; existing installs keep working; relisting is automatic once added. URLs: https://shopify.dev/changelog/posts/ip-allowlists-are-now-required-for-public-apps (2026-11-05) and https://shopify.dev/changelog/blog/app-security-updates-thank-you-plus-what-s-required-next (2026-11-13). Dynamic egress: allow the hosting provider's ASNs (up to 10) and up to 10 countries; requests outside get 403: https://shopify.dev/changelog/posts/app-ip-allowlists-now-support-apps-with-serverless-hosting.
- Why it applies: v2 calls the Admin API (token exchange, `order(id:)` lookups, `discountRedeemCodeBulkAdd`, metafield writes) from Supabase Edge Functions, which have dynamic egress. Nothing in the repo or runbooks mentions an IP allowlist. For v1 (no Admin API calls) the blog post scopes it to "public apps that call the Admin API", but the changelog post says "All public apps". If Shopify applies it to v1, the app cannot be listed.
- Mitigation: (1) find Supabase Edge Functions' egress ASN(s) and region (ap-south-1 means country India, possibly others), configure the allowlist in the app's Settings, use "Test them against recent traffic" first; (2) add it as blocker R9 in ROLLOUT_U1 and ROLLOUT_U2, and to STAGING for the dev app; (3) ask Q2 whether v1 needs one with scopes `""`. Configuring it now for v1 is cheap and removes the doubt.

### F3. v1: no merchant-facing UI, app URL is the marketing site
- Rule: 2.1.3 "All apps in the Shopify App Store must be operational through a UI". 2.2.2: off-platform features must be integrated directly within the Shopify Admin. 2.3.3 "Redirect to the app UI after installation." 2.3.2: authenticate with OAuth immediately after install. URL: app-store-requirements (2.1.3, 2.2.2, 2.3.2, 2.3.3).
- Why it applies: `main` has `embedded = false`, `application_url = https://www.shoperks.in`, no auth flow. A reviewer who clicks the app in the admin lands on the marketing site. Merchant settings exist only in the checkout editor.
- Mitigation: if v1 is rejected on this, do not argue; resubmit with the U1 embedded admin (already built, fixes 2.1.3, 2.2.2, 2.2.3, 1.1.1, 2.3.x). Keep the review notes pointing to the checkout editor settings as the UI in the meantime.

### F4. v2: derived data from host stores given to advertiser merchants (API Terms 6.2.8, 6.2.1, 6.2.5, 2.3.19)
- Rules (API License and Terms of Use, "Last updated on: October 7, 2026", https://www.shopify.com/legal/api-terms):
  - 6.2.8: do not transfer data received from Shopify "(including anonymous, aggregate or derived data)" to third parties, except as necessary to provide the app's services or with the merchant's or Shopify's express authorisation.
  - 6.2.1: use Merchant Data only as necessary to provide the app's services and within the limits and purposes the merchant specifies.
  - 6.2.5: "not use information from Merchants or Customers for competitive benchmarking".
  - 2.3.19: no app whose primary purpose is transferring, sharing, selling or disclosing Merchant Data to third parties without Shopify's prior written consent; Shopify decides the primary purpose.
  - Customer Data is defined to include "order information".
- Why it applies: host order context (order id, amount, currency, category, price band) comes from host stores; U2 advertiser reports group results by host category, the lift report uses serves on host pages, and U1 ranking pools claim and serve counts across hosts. Each advertiser is a different merchant (a third party to the host). Redemption matching uses the advertiser's own webhooks (fine).
- Mitigation: (1) host Merchant Terms must expressly authorise sharing aggregate results by category with partner brands (the 6.2.8 "express authorisation" exception), and the "What we share" page must say the same; (2) minimum cell size (for example 30 claims, as WP25 plans) on every advertiser breakdown; never per-host, never a single host category with one host; (3) keep L3 open with the lawyer and ask Q3; (4) never describe Shoperks as a data or audience network anywhere (2.3.19).

### F5. Off-platform billing (future) and paying host merchants
- Rule: 1.2 "Apps that use off-platform billing cannot be distributed through the Shopify App store," unless Shopify notifies otherwise; all app charges through Shopify App Pricing or the Billing API. 5.5.3 (product sourcing section): all other app charges through the Billing API. 1.1 intro: apps that provide unapproved services "such as unauthorized payments, marketplaces" are not allowed. URL: app-store-requirements (1.1, 1.2, 1.2.1, 5.5.3). Partner Program Agreement ("Last updated: February 27, 2026", https://www.shopify.com/partners/terms) Part C 2.4.1: App Developers must use the Shopify Billing Resource unless Shopify agrees in writing; C.2.1.2: Shopify may remove any app "at any time for any reason".
- Why it applies: the plan is per-redemption fees from partner brands (merchants who install the app) and revenue share paid to hosts. Charging an installed merchant by invoice, Razorpay or card outside Shopify is off-platform billing. Paying hosts moves money between merchants through Shoperks; no Shopify rule found allows or forbids it outright, but it is close to "unauthorized payments".
- Mitigation: (1) bill advertisers only through the Billing API usage charges (a usage-based subscription with a capped amount) on the advertiser's own install; (2) do not take payment from any Shopify merchant outside Shopify, including "brands" who never install (if they are Shopify merchants, Shopify may still see it as circumvention); (3) do not build host payouts until Q4 is answered in writing; (4) keep pricing text only in the listing's pricing section (4.2.3).

### F6. Image beacon as a tracking technology (API Terms 6.3.2)
- Rule: 6.3.2 "You will only use the approved pixels, tags, or other forms of tracking technologies made available by Shopify". URL: https://www.shopify.com/legal/api-terms (6.3.2).
- Why it applies: the banner's `<Image>` requests `/api/px?shop=&order=` to log an impression server-side. It sets no cookie, but it is a request whose purpose is measurement, which is the plain meaning of a "pixel". U2 adds an `sp` token on partner links.
- Mitigation: (1) say it plainly in review notes (an icon request that logs shop and order id, no cookies, no buyer data); (2) plan the move to Shopify App Events: from API 2027-01, checkout UI extensions can call `shopify.appEvents.emit()`, with no network access, sent only after the buyer allows analytics (https://shopify.dev/changelog/posts/app-events-send-events-from-checkout-and-customer-account-ui-extensions, 2026-10-28). Caveat: events land in Dev Dashboard logs and merchant analytics; whether the app backend can read them for counting is not stated (Q5). (3) Fallback: count impressions from a strict-sandbox web pixel on `checkout_completed`, which is Shopify's approved route for analytics on the order status page (https://shopify.dev/docs/apps/build/online-store/script-tag-deprecation/order-status).

### F7. (Resolved by lead, 2026-12-03) v1 API version
- The submitted v1 is `v2/baseline`, whose extension uses `api_version = "2026-10"`. `main` is stale at 2025-07 and is not what was submitted. Action: update `main` from `v2/baseline` after review so nobody deploys from it.
- Original finding kept below for the record.

- Rule: stable versions supported "for a minimum of 12 months"; requests to an inaccessible version fall forward to the oldest accessible stable version; Shopify CLI "prevents deploys targeting versions older than 12 months" for UI extensions. URL: https://shopify.dev/docs/api/usage/versioning.
- Why it applies: `main` extension toml has `api_version = "2025-07"` (released 2025-07-01, so past the minimum by about 5 months). If the submitted version was built from `main`, a reviewer may see warnings, and any fix to v1 cannot be redeployed on that version.
- Mitigation: run `shopify app versions list` and check the live version's extension api_version. If v1 is rejected for any reason, resubmit on `2026-10` (already on `v2/integration`).

### F8. Buyer emails: reminders and the sync-to-admin rule (v2)
- Rules: API Terms 6.2.6: do not communicate with Customers directly or indirectly, unless the information came from another source such as the customer, or the Merchant Agreement grants consent. API Terms 2.3.17: public apps must automatically sync to the Merchant Store Admin the Customer Data in Shopify's guidelines. Guidelines (https://shopify.dev/docs/apps/build/compliance/api-terms-compliance): applies to data "collected or updated by your app" for customers that originate from the merchant's online store or POS; fields include email and marketing consent. App Store 5.1.5: return customer data collected through a Shopify hosted service (Online Store, POS) to the merchant's admin. PPA Part A 9.14(2)(ii) repeats "will not communicate with Customers". 5.6.8: extensions must not collect information already captured by the standard checkout form.
- Why it applies: the buyer is the host merchant's customer (they "originate from the merchant's online store"); Shoperks collects their email on shoperks.in and may email them a reminder about another merchant's coupon. Shoperks' position (email typed by the buyer on a non-Shopify site, own first-party data) is reasonable for 6.2.6 ("from another source, such as the customer") and 5.1.5 (not Shopify hosted), but 2.3.17's guideline wording ("collected ... by your app" for customers originating from the online store) does not mention where collection happens. If Shopify reads it broadly, Shoperks would have to sync buyer emails to the host admin, which contradicts the privacy promise. A reviewer may also see the portal as re-collecting the email checkout already has (5.6.8 spirit, though the form is not in the extension).
- Mitigation: keep reminders off (flag) until L2 and Q6 are answered; keep the email optional for the reveal if legally possible (DPDP D2 already questions necessity); never use the email for anything but the claim and the one consented reminder.

### F9. Submission policy changes (Nov 10 2026) and quality checks
- Rules: identity verification required for new submissions; "Cooldowns get longer with each repeated rejection"; apps with zero installs after six months are removed to Draft with a 90-day cooldown. URLs: https://shopify.dev/changelog/posts/shopify-app-store-submission-requirements-build-grow-then-expand (2026-11-10); https://shopify.dev/docs/apps/launch/app-store-review/submit-app-for-review ("Submission limits", "temporary suspensions"); https://shopify.dev/docs/apps/launch/app-store-review/app-quality-checks ("App usefulness check").
- Why it applies: v1 is a new app. Each rejection now costs more time, so resubmitting quickly with half-fixes (F1, F3) is expensive. Free installs count as active installs for the usefulness check, but the "10 paid installs before another new app" limit does not matter unless a second app is planned.
- Mitigation: answer reviewer feedback in full the first time; prepare the 5.6.3 and 2.1.3 answers now (ROLLOUT_U2 0.1 has the 5.6.3 text).

### F10. 5.6.1 feature-complete and 4.3.8 geography (v1)
- Rules: 5.6.1 "Checkout extensions must be feature-complete, and provide novel functionality or content." 4.3.8: specify geographic requirements in the listing if needed for the app to function. URL: app-store-requirements (5.6.1, 4.3.8).
- Why it applies: ROLLOUT_U1 H3 says prod has only `(Demo)` brands, hidden on non-development stores. A reviewer on a non-dev store sees an empty portal. Offers are INR / India brands.
- Mitigation: one real, live partner deal before the reviewer tests (H3); state India (and INR) in the listing's geographic requirements if offers only work for Indian buyers.

---

## 3. What is clearly fine

- Compliance webhooks: all three topics subscribed; App Store apps must subscribe and verify before submission, respond 2xx, return 401 on invalid HMAC, complete within 30 days; `customers/redact` arrives 5 days after the request (was 10 days, changed 2026-11-10), `shop/redact` 48 hours after uninstall. https://shopify.dev/docs/apps/build/compliance/privacy-law-compliance and https://shopify.dev/changelog/posts/updated-handling-of-customer-data-erasure-requests. Only re-check that the live `SHOPIFY_API_SECRET` is current (CLAUDE.md blocker 2).
- No `network_access`, no buyer PII read in the extension, no checkout form fields, no countdown timers (5.6.6), no payment fields (5.6.9), no order total changes (5.6.5), no app branding in the block (5.1.4).
- Thank You / order status upgrade: script tags on the order status page were sunset (Plus 2025-08-28, others 2026-08-26); Shoperks already uses a checkout UI extension, which is the supported path. https://shopify.dev/docs/apps/build/online-store/script-tag-deprecation/order-status.
- Network access declarations (Dec 8 2026 deploy/submission block, Jan 1 2027 delist): checkout UI extensions alone do not trigger it. https://shopify.dev/docs/apps/build/security/storefront/declare-network-access.
- v2 expiring offline tokens (`expiring=1`, refresh, encrypted): matches 3.1.2 "Non-expiring offline access tokens aren't permitted" and the Jan 1 2027 migration deadline (https://shopify.dev/changelog/posts/migrate-to-expiring-offline-access-tokens-before-january-2027).
- v2 GraphQL-only Admin API (2.2.4), App Bridge (2.2.3), session tokens (1.1.1), managed install (2.3.1).
- v2 scopes: `read_orders` with no Level 2 fields and `include_fields` minimisation fit PCD Level 1 requirements 1 (minimum data), 3 (stated purposes), 8 (retention), 9 (encryption). https://shopify.dev/docs/apps/launch/protected-customer-data. Requirement 6 (automated decisions with significant effects) does not bite: coupon ranking has no legal or significant effect.
- Discount codes on the advertiser's own store: `discountRedeemCodeBulkAdd` needs `write_discounts`, max 250 codes per call, async (https://shopify.dev/docs/api/admin-graphql/latest/mutations/discountRedeemCodeBulkAdd). The advertiser installs the app, opts in, and the codes are its own discounts. No rule found against it.
- AI/ML (2.3.24): the per-advertiser learning score uses only that merchant's data with that merchant's consent, which is the clause's own exception. Inference-only uses are "not restricted" per Shopify staff (forum link in LEGAL_REVIEW L1; staff forum posts are not binding).
- Reviews (1.3, 1.3.1): no incentives. Billing while free: nothing to bill.
- Merchant Agreement (API Terms 6.1.2): no exclusivity or non-compete terms (effective 2025-01-01); drafts comply as far as seen.

---

## 4. Unknowns: draft questions for Shopify Partner Support (NOT sent)

Send from the Partner Dashboard (Support), app "Shoperks" (client id in CLAUDE.md). Ask for a written answer and keep it in `docs/v2/compliance/`.

Q1 (5.6.3, send now):
"Our app Shoperks is in App Store review. It adds a merchant-placed Thank You page block (checkout UI extension) that shows the store's own thank-you reward: a link to claim one coupon from a partner brand that the merchant has chosen or allowed. The merchant turns it on, picks categories, can block any brand or category, and can require manual approval of every brand. Partner brands pay per redeemed coupon (later), and we may share that revenue with the host store. Does this fall under requirement 5.6.3 ('Don't display self-promotion or advertisements in checkout extensions')? If it does, what changes would make it acceptable (for example merchant approval of each brand, no payment to the host, or a different surface)?"

Q2 (IP allowlist):
"Our public app version in review has no access scopes and makes no Admin API calls (it is a checkout UI extension plus compliance webhooks). Does the IP allowlist requirement of 20 November 2026 apply to it? Our next version will call the Admin API from Supabase Edge Functions with dynamic egress: is allowing the provider's ASNs plus country India acceptable, and does the allowlist also cover token exchange requests?"

Q3 (API Terms 6.2.8 and 2.3.19):
"Brands that publish offers through our app see reports of their own offers only: claims and redemptions, grouped by the host store's product category (never store names, minimum 30 claims per group). Host merchants agree to this in our Merchant Terms. Is this allowed under API Terms 6.2.8 (derived data) when the host merchant expressly authorises it, and is our app's primary purpose acceptable under 2.3.19?"

Q4 (billing and payouts):
"We plan to charge brands per redeemed coupon. Brands that install our app would be charged through Billing API usage charges. (a) May we charge brands that are not Shopify merchants outside Shopify? (b) May we pay host merchants a share of those fees (bank transfer in India), or is that an unapproved payment service under requirement 1.1?"

Q5 (App Events and tracking, 6.3.2):
"Our Thank You extension loads an icon image from our server and we count that request as an impression (shop domain and order id only, no cookies). Is this an acceptable tracking method under API Terms 6.3.2, or must we use App Events or a web pixel? Can our backend read App Events sent by our extension (2027-01) to count impressions?"

Q6 (2.3.17 sync):
"After clicking our Thank You page link, a buyer may type an email on our own website (not Shopify hosted) to claim a partner brand's coupon. Must that email be synced to the host merchant's admin under API Terms 2.3.17 and the API terms compliance guidelines, given the email is for our service and the host already has the buyer's checkout email?"

Q7 (exit warning, optional):
"Does the customer exit warning for external links apply to links from a checkout UI extension on the Thank You page, and does `allowed_navigation_hosts` in shopify.app.toml remove it there?"

---

## 5. Watch list (baseline for the weekly diff)

For each URL: clauses to diff, today's wording paraphrased, last-changed date if shown. "No date" means the page shows none; diff the text.

| # | URL | Clauses to watch | Today's wording (2026-12-03) | Date shown |
|---|---|---|---|---|
| W1 | https://shopify.dev/docs/apps/launch/shopify-app-store/app-store-requirements | 5.6.2, 5.6.3 | 5.6.2 heading: give merchants full control over promotional content. 5.6.3 heading: don't display self-promotion or advertisements in checkout extensions. Both bodies: don't use checkout extensions to promote your app, related apps, or request reviews. | No date |
| W1 | same | 5.8.9 | Post-purchase app must not include ads or promotions to services outside the merchant's shop. | No date |
| W1 | same | 5.6.1, 5.6.5, 5.6.6, 5.6.8 | Feature-complete and novel; explicit consent for order total changes; no countdown timers; don't collect data already captured by the checkout form. | No date |
| W1 | same | 1.1 intro, 1.1.6, 1.1.14 | No apps that circumvent core workflows or provide unapproved services (examples: unauthorized payments, marketplaces, agency brokering, content copying, refunds, lending). 1.1.6: no classifieds-style marketplaces; marketplaces should be sales channels. | No date |
| W1 | same | 1.2, 1.2.1, 1.2.2, 5.5.3 | No off-platform billing unless Shopify notifies otherwise; all charges via App Pricing or Billing API; handle reapproval on reinstall. | No date |
| W1 | same | 1.1.1, 2.1.3, 2.2.1 to 2.2.4, 2.3.1 to 2.3.4 | Session tokens, works without third-party cookies; UI required; must use Shopify APIs; embedded experience; latest App Bridge (since 2024-03-13); GraphQL only for new public apps (since 2025-04-01); install from Shopify surface, OAuth first, redirect to app UI. | No date |
| W1 | same | 3.1, 3.1.2, 3.2.x | Industry-standard security; public apps must use expiring offline tokens, non-expiring not permitted; scope-specific justifications (read_all_orders etc.). | No date |
| W1 | same | 4.2.3, 4.3.3, 4.3.8, 4.5.3, 4.5.4 | Pricing only in pricing section; no stats or claims in listing; state geographic requirements; screencast in English; working test credentials. | No date |
| W1 | same | 5.1.4, 5.1.5 | App branding in storefront only when buyers interact with it; return customer data collected through Online Store or POS to the merchant admin (refers to API Terms 2.3.17). | No date |
| W2 | https://www.shopify.com/legal/api-terms | Header date | "Last updated on: October 7, 2026". Any change = full re-read. | 2026-10-07 |
| W2 | same | 2.3.17 | Public apps must auto-sync to the Merchant Store Admin the Customer Data in the guidelines. | 2026-10-07 |
| W2 | same | 2.3.19 | No app whose primary purpose is transferring, sharing, selling or disclosing Merchant Data, without Shopify's prior written consent; Shopify decides primary purpose. | 2026-10-07 |
| W2 | same | 2.3.24 | No use of Shopify-derived data (incl. anonymous, aggregate, derived) to create, train, fine tune or improve ML/AI, except with Shopify consent or, for one store's Merchant Data, that merchant's consent. | 2026-10-07 |
| W2 | same | 6.1.2, 6.1.3 | Merchant Agreement required; since 2025-01-01 no exclusivity beyond term and no non-compete. Privacy policy with notice and consent. | 2026-10-07 |
| W2 | same | 6.2.1, 6.2.2, 6.2.3, 6.2.5, 6.2.6, 6.2.8, 6.2.10 | Use only as necessary and as the merchant specifies; no sharing with third parties; delete within 30 days of uninstall; no competitive benchmarking; no contacting Customers unless data came from another source such as the customer, or the Merchant Agreement consents; no transfer of data from Shopify incl. anonymous, aggregate or derived, except as necessary for the app's services or with express authorisation; notify Shopify of breaches within 24 hours. | 2026-10-07 |
| W2 | same | 6.3.2 | Only approved pixels, tags or tracking technologies made available by Shopify. | 2026-10-07 |
| W3 | https://www.shopify.com/partners/terms | Header date; Part A 9.14, 9.15; Part C 2.1.2, 2.2.1, 2.4.1 | "Last updated: February 27, 2026". Use partner-obtained data only to serve that merchant, no sharing, no communicating with Customers; no AI training on Merchant or Customer Data; Shopify may remove any app at any time; revenue share 15% / 80% figures; must use Shopify Billing Resource unless agreed in writing. | 2026-02-27 |
| W4 | https://shopify.dev/docs/apps/launch/protected-customer-data | Level 1 items 1 to 9, Level 2 fields, data table | Minimum data, inform merchants, purpose limitation, apply consent, honour opt-out of data sale, opt-out for significant automated decisions, privacy agreements with merchants, retention, encryption. Level 2 = name, address, email, phone. Orders and order-related webhooks are protected data. | No date |
| W5 | https://shopify.dev/docs/apps/launch/app-store-review/submit-app-for-review | Submission limits, temporary suspensions, PCD note | One new app in review at a time; 10 paid installs per published app before another new app; escalating cooldowns; "Applying for protected customer data isn't possible while the app is under review." | No date |
| W6 | https://shopify.dev/docs/apps/launch/app-store-review/app-quality-checks | App usefulness check; quality check deadlines | Published 6+ months with no active installs: back to Draft, 90-day cooldown. 7 days to answer a quality check, 30 days to fix or may be unpublished. | No date |
| W7 | https://shopify.dev/docs/apps/build/compliance/privacy-law-compliance | Compliance webhooks | Three topics mandatory for App Store apps; 2xx ack; 401 on bad HMAC; complete within 30 days; customers/redact 5 days after request; shop/redact 48 hours after uninstall. | No date |
| W8 | https://shopify.dev/docs/apps/build/compliance/api-terms-compliance | Customer data sync scope | Applies to data collected or updated by your app for customers originating from the online store or POS; fields include email and marketing consent. | No date |
| W9 | https://shopify.dev/docs/api/checkout-ui-extensions/latest/targets/thank-you/block | Target guidance, latest version | Latest = 2026-10 (2027-01 RC listed). No write access on Thank You targets. Examples: loyalty, surveys, referral links. No content restrictions stated. | No date |
| W10 | https://shopify.dev/docs/apps/build/checkout/capabilities | network_access | Enabled in Dev Dashboard (Settings, Access requests, Enable network access), automatic approval. Note: CLAUDE.md lesson 1 says this button is gone; today's docs describe it. | No date |
| W11 | https://shopify.dev/docs/apps/build/security/storefront/declare-network-access | Scope, deadlines | Online store only; checkout UI extensions alone do not require it; `allowed_sources` required from 2026-12-08 for in-scope apps; `allowed_navigation_hosts` optional, skips exit interstitial on the online store. | No date |
| W12 | https://shopify.dev/docs/api/usage/versioning | Support window | Each stable version supported at least 12 months; quarterly releases; fall forward to oldest accessible stable version; CLI blocks UI extension deploys older than 12 months. | No date |
| W13 | https://shopify.dev/docs/api/admin-graphql/latest/mutations/discountRedeemCodeBulkAdd | Scope and limits | `write_discounts`; max 250 codes per call; async with bulk creation id. | No date |
| W14 | https://shopify.dev/changelog | New entries (filter: checkout UI extensions, App Store, protected customer data, security, discounts, API versions) | Latest entry seen: 2026-12-02. Key recent: IP allowlists required (2026-11-05, enforced 11-20); network access declarations (2026-11-19, 12-08 / 2027-01-01); App Store submission requirements (2026-11-10); erasure 10 to 5 days (2026-11-11); App Events from checkout UI extensions (2026-10-28, API 2027-01); expiring offline tokens before 2027-01-01 (2026-10-27); metafield `owner_type` required in 2027-01 (2026-10-08); MFA on partner accounts (announced 2026-11-13). | Entries dated |
| W15 | https://shopify.dev/changelog/posts/ip-allowlists-are-now-required-for-public-apps | Scope | "All public apps"; bulk ops failed from 2026-11-12; delist and block new installs from 2026-11-20; extension request form available. | 2026-11-05 |
| W16 | https://shopify.dev/changelog/posts/app-events-send-events-from-checkout-and-customer-account-ui-extensions | Capability | `shopify.appEvents.emit()` from API 2027-01; no network access; only after buyer allows analytics; no personal data in attributes; events in Dev Dashboard logs. | 2026-10-28 |
| W17 | https://apps.shopify.com/aftersell and https://apps.shopify.com/rokt-ecommerce | Precedent | Aftersell listed, promotes Rokt Thanks partner offers (Disney+, Nike) on confirmation page, "earn up to $0.80 per order". Rokt Ecommerce: "not currently available on the Shopify App Store". A delisting of Aftersell or removal of that wording would be a strong 5.6.3 signal. | No date |

---

## 6. Notes for the repo (no code changed)

- LEGAL_REVIEW.md "Sources checked (2026-11-28)" still matches today: API Terms date unchanged (October 7, 2026). Add to it: IP allowlist (F2), App Store 3.1.2, the 2026-11-10 submission policy, App Events.
- ROLLOUT_U1 and ROLLOUT_U2 blockers do not list an IP allowlist. Suggest R9: "IP allowlist configured for the production app (Supabase ASN plus country), tested against recent traffic".
- CLAUDE.md lesson 1 (network access button gone) conflicts with today's capabilities page. Not urgent since the banner needs no fetch.
- India: no Shopify page fetched today adds India-specific requirements beyond 4.3.8 (state geographic limits in the listing). DPDP and Consumer Protection items stay with the lawyer (LEGAL_REVIEW D1 to D11, S6).
