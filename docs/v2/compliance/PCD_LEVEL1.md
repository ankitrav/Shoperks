# Protected customer data, Level 1 answers (WP23)

Source of the requirements: https://shopify.dev/docs/apps/launch/protected-customer-data (read 2026-11-28).
Where: Dev Dashboard, Apps, Shoperks, Settings, Access requests, Protected customer data, Manage.
Level requested: **Level 1 only** ("Customer data"). **No protected customer fields** (name, address, email, phone) are selected. Shopify allows dev-store testing after the details are saved, before review (needed for WP16 spike U2-2).

## Why Shoperks needs protected customer data (reasons box)
Pick the reason options that match "app functionality" and "analytics/reporting for the merchant" in the form (check the exact option names in the dashboard). Free text:
> Shoperks subscribes to order webhooks (orders/create, orders/paid, orders/cancelled, refunds/create) with include_fields limited to order id, time, totals, currency, payment status, cancellation, refunds, discount codes and landing page. We use them to confirm that a reward claim comes from a real order before a single-use code is issued, and to count orders on a brand's own store that used a Shoperks code or link, for that brand's report. The landing page is reduced to our own reference number before it is stored. We never request names, emails, phone numbers or addresses.

## Data protection details (the nine Level 1 requirements)

| # | Requirement (Shopify) | Answer | Evidence in the app |
|---|---|---|---|
| 1 | Process only the minimum personal data required. | Yes. Webhook `include_fields` list; no customer object; `landing_site` replaced by `{"sp": token or null}` before the receipt is stored; JIT order lookup asks only id, createdAt, displayFinancialStatus, cancelledAt, currentTotalPriceSet. | `shopify.app.shoperks.toml`; `webhooks` function scrub (WP10); SCOPE_U2 3.2, 3.5. |
| 2 | Inform merchants what personal data you process and why. | Yes. In-app "What we share" page; Merchant Terms section 4; Advertiser Terms section 4; privacy policy. | `admin-app` Privacy screen; `texts/host_terms@2026-12-01.md`. |
| 3 | Limit processing to the stated purposes. | Yes. Order data is used only to verify claims, count redemptions and attributed orders, prevent fraud and report to the merchant it belongs to. No advertising use, no sale, no profiles, no ML training (API Terms 2.3.24). | SCOPE_U2 section 1 matrix; Merchant Terms 4.3, 4.4. |
| 4 | Respect and apply customer consent decisions. | Yes. Buyer emails are collected by Shoperks on its own site only after an unticked consent box; reminder emails only with a second unticked box; versions stored per claim; unsubscribe honoured through a suppression list. | Draft 017, 018; BUYER_CONSENT_TEXTS.md. |
| 5 | Respect customer decisions to opt out of data sharing. | Yes. We do not sell or share customer data with third parties. Brands see only totals for their own offers. `customers/redact` is processed automatically. | Privacy policy "What we do not do"; `gdpr` function. |
| 6 | Automated decision-making with legal or significant effects: let customers opt out. | Not applicable. Offers are chosen by fixed rules based on the store and the order context (category, order value), not on a profile of the buyer, and choosing which coupon to show has no legal or similarly significant effect. Buyer personalisation is not built into Update 2. | SCOPE_U2 4.4; flag `buyer_personalisation` off. |
| 7 | Privacy and data protection agreements with merchants. | Yes. Merchant Terms (version 2026-12-01) accepted in the app with version, time and staff user id. | `t_legal_acceptance`; HOST_TERMS_UPDATE.md. |
| 8 | Apply retention periods. | Yes. Webhook receipts 30 days; banner order details 90 days; verified order, redemption and attributed-order rows (no buyer details) until `shop/redact` (a fixed period is LEGAL_REVIEW D7); claim contact data 12 months; reminder records 13 months; detailed events 25 months; shop data deleted on `shop/redact` (48 h after uninstall). Scheduled purge jobs. | Migrations 005, 007 (`shoperks_purge_contacts`), draft 018; privacy policy. |
| 9 | Encrypt data at rest and in transit. | Yes. TLS everywhere; Supabase disk encryption; shop tokens additionally AES-GCM encrypted with a key held outside the database. | `_shared/tokens.ts`; SCOPE 4.4. |

## Level 2
Not requested. If Shopify reviewers ask: the buyer email on our portal is typed by the buyer on shoperks.in and is not a Shopify protected customer field; Shoperks never reads email from Shopify. (We still meet several Level 2 practices: separate staging project with no real data, staff access limited to the founder, encrypted backups on Supabase Pro.)

## Before submitting the form
- Confirm in WP16 (spike U2-2) that the orders webhooks with `include_fields` and `landing_site` deliver on dev stores after these details are saved.
- Confirm the privacy policy URL in the listing points to the published Update 2 text.
