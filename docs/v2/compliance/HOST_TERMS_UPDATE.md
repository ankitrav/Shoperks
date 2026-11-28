# Host terms update, Update 2 (WP23)

Canonical text: `texts/host_terms@2026-12-01.md` (doc `host_terms`, version `2026-12-01`,
SHA-256 `e550f07108fb29f8d42879766e4bc736c8632f13671bfb207296475ba5520010`, grants `{"customer_contact": true}`).

## Why there is a "host terms" document at all
The repo has no earlier merchant terms: U1 relied on the privacy policy and the in-app "What we share" page. Shopify API Terms 6.1.2 require a Merchant Agreement presented to the merchant (and 6.1.2 also requires it to say the developer, not Shopify, is responsible for the app, and, since 1 January 2025, to contain no exclusivity or non-compete terms). PCD Level 1 requirement 7 asks for privacy and data protection agreements with merchants. So this draft is the first full Merchant Terms, titled "Shoperks Merchant Terms" for merchants, stored as doc `host_terms`. It applies to every install; the Advertiser Terms add to it.

## What is new in this version
| Clause | Purpose |
|---|---|
| 1.2 | Shoperks solely responsible; Shopify not a party (API Terms 6.1.2). |
| 2.3 | No exclusivity or non-compete (API Terms 6.1.2, from 2025-01-01). The host's own blocklists are the host's choice, not a restriction on the host. |
| 3 | Free. Any future charge only after acceptance in the app, billed through Shopify (SCOPE 4.6: nothing reads as off-platform charging). |
| 4 | Data processing terms: fields received, purposes, no sale, no ML training, retention, deletion within 30 days of uninstall (API Terms 6.2.3), sub-processors, encryption, incident notice. |
| 5 | Buyer emails are collected by Shoperks on shoperks.in, never given to the host. |
| **6 (customer-contact clause)** | The merchant's consent under API Terms 6.2.6 for one reminder email to a buyer who claimed and ticked the separate reminder box. Limits: one email per coupon, from Shoperks, no store name, no other offers, one-click unsubscribe, no other use. Withdrawal by email, effective in 5 business days (ops: `fn_legal_revoke` for `host_terms` grants, or a per-shop flag; see note below). |
| 11.1 | New permissions apply only after the merchant accepts the version in the app. This is what `fn_legal_active(shop, 'host_terms', 'customer_contact')` checks before each reminder (draft 018 skip reason `host_terms`). |

## How it is shown (WP8 owns the UI)
- New installs: the onboarding Welcome step shows "I accept the Shoperks Merchant Terms" (link to the published URL) before Continue.
- Existing installs: a one-time Home card "Updated terms: Shoperks can now send one reminder email to buyers who ask for it. Read the terms" with "Accept". Until accepted, everything works as in U1 and reminders for claims from that store are skipped.
- `POST /api/admin/host/terms {version:"2026-12-01"}` stores the acceptance with the staff user id.

## Implementation note for the lead
Withdrawal of 6.4 is handled by email. Revoking the whole `host_terms` acceptance would also remove the merchant's acceptance of the other clauses. Suggest WP19 checks a per-shop `customer_contact_withdrawn_at` (or a `t_legal_acceptance` row for a separate doc) instead. Not in the current drafts; flagged in LEGAL_REVIEW L2.
