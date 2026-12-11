# Privacy policy diff, Update 1 draft to Update 2 draft (WP23)

Base: `portal-site/rewards-privacy.html` (U1 draft, WP7). New: `docs/v2/compliance/rewards-privacy.u2.html`.
Publish the new text only with the U2 release, after legal review. WP24 copies it over `portal-site/rewards-privacy.html` and into shoperks-website. Do not edit `portal-site/` from WP23.

| Section | Change | Why (feature or rule) |
|---|---|---|
| Header | "SHOPERKS PRIVATE LIMITED" in capitals, website added. | Matches the registered name. |
| Who this covers | Adds merchants who publish offers. New paragraph: Shoperks is the data fiduciary for the email given on the portal; store data is used only to provide the app to the merchant. | WP8 advertiser role; DPDP Act 2023 roles; API Terms 6.2.1 (use only for purposes set by the merchant). |
| What we collect | Claim purpose adds "show it to you again if you come back" (already true in U1 reveal flow). | Matches consent text `buyer_claim_consent@2026-12-01`. |
| What we collect | NEW bullet "If you also tick Email me one reminder" with anchor `#reminder-consent`: one email per coupon, never names the store. | WP19 reminder email (SCOPE_U2 5.2). |
| What we collect | NEW bullet "Order checks with the store you bought from" (order id, time, total, currency, payment status). | WP10 verified claims and JIT lookup (`read_orders`). |
| What we collect | NEW bullet "Shop links and reference numbers": random reference number per serve, carried on the link, only the number kept from the landing page. | WP10 token attribution, `landing_site` reduced to `{sp}` before storage; WP18 auto-apply links. |
| What we collect | NEW bullet "Some offers are part of a short test" (about 1 in 20 serves, link without coupon). | WP21 coupon lift test, on by default at 5% (lead decision). |
| What we collect | Merchant bullet adds primary web address and the staff user id of the person who accepts terms. | WP8 `primary_domain`, `t_legal_acceptance.accepted_by`. |
| What we collect | NEW bullet "From brands that publish offers" (order fields needed to count results). | WP10 advertiser side. |
| What we collect | Usage counts add "used" and "reminders sent". | WP11 metrics. |
| What we share, renamed "What we do not do" | Adds "we don't build a profile of you" and "no ML or AI training on Shopify store data". Providers moved to their own section. | API Terms 2.3.24; buyer personalisation is off (not described). |
| Service providers (NEW table) | Adds **Resend** as a sub-processor for reminder emails, location "outside India" pending confirmation. Adds Shopify for clarity. | Lead decision (Resend); DPDP Act s.8(2) processor under contract, s.16 transfers. |
| How long we keep data | Contact details 12 months (unchanged) now include name. NEW: reminder records deleted at 13 months and hold no address of their own. NEW: unsubscribe list keeps only a one-way hash. NEW: order records used to confirm claims and count results are kept until uninstall (no buyer details; no time limit in the drafts yet, LEGAL_REVIEW D7). Uninstall: adds "within 30 days of uninstall" as an outer bound. | Draft 018 retention; suppression list; API Terms 6.2.3 (30 days). |
| Your choices, renamed "Your choices and rights" with anchor `#claim-consent` | Adds: email optional; reminder box separate and never pre-ticked; withdrawal at any time and its effect; correction; nominee; right to complain to the Data Protection Board of India. Keeps "We reply within 30 days" and "answered within 30 days" for Shopify data requests (U1 review L2 fix). | DPDP Act ss.6(4), 11 to 14; DPDP Rules 2025 Rule 3 notice contents. |
| Security | Adds breach notice sentence. | DPDP Rules 2025 Rule 7. |
| Children (NEW) | Adults only; under 18 should not enter an email. | DPDP Act s.9 (verifiable parental consent for under 18s): we avoid processing children's data rather than verify age. LEGAL_REVIEW D5. |
| Changes (NEW) | New effective date; re-ask before a new use. | Purpose limitation. |
| Contact and grievances | Adds grievance contact name placeholder and the registered address. | DPDP Act s.8(9) and Rule 3 (contact for rights and grievances). |

Placeholders that must be filled before publishing: effective date, Resend region, grievance contact name (registered address filled 2026-12-11).

Not added on purpose: buyer personalisation ("Tell us what you like"), payouts, billing, insights page. None of them is in Update 2.

Follow-up for WP18 (not WP23): the portal still has an optional "Name" field (`portal-site/rewards.html`, input `nm`). Nothing in U2 uses it. Recommend removing it (data minimisation, PCD Level 1 requirement 1); then drop "your name, if you choose to give it" from the policy in the same release.
