# Legal review list, Update 2 (WP23)

For: an Indian lawyer with data protection and SaaS contract experience. Status: open. Nothing here is a founder decision; the founder only approves the cost (SCOPE_U2 13, question 3).
Documents to review: `texts/host_terms@2026-12-01.md`, `texts/advertiser_terms@2026-12-01.md`, `texts/advertiser_learning_consent@2026-12-01.txt`, `texts/buyer_*@2026-12-01.txt`, `rewards-privacy.u2.html`, `BUYER_CONSENT_TEXTS.md` (email copy).
After any wording change: add a new version file (or, before first publication, edit and re-run `node scripts/consent-hash.mjs`), remove the "DRAFT" line, and mark the entry published in the lock file.

Priority: **B** = blocks Update 2 submission; **S** = should fix before launch; **U3** = blocks an Update 3 feature only.

## Sources checked (2026-11-28)
- Shopify API License and Terms of Use, "Last updated on: October 7, 2026": https://www.shopify.com/legal/api-terms (sections 2.3.17, 2.3.24, 6.1.2, 6.1.3, 6.2.1 to 6.2.8, 6.3.2).
- Shopify App Store requirements: https://shopify.dev/docs/apps/launch/shopify-app-store/app-store-requirements (4.2.3, 4.3.3, 4.5.3 to 4.5.5, 5.1.5, 5.6.2, 5.6.3, 5.8.9).
- Shopify protected customer data: https://shopify.dev/docs/apps/launch/protected-customer-data (Level 1 requirements 1 to 9).
- Shopify staff on AI/ML scope: https://community.shopify.dev/t/clarification-needed-on-ai-ml-restriction-scope-can-merchant-consented-anonymized-data-be-used-for-model-training/31610
- Digital Personal Data Protection Act 2023 (MeitY).
- DPDP Rules 2025, notified 13/14 November 2025. Phases: Board rules in force on notification; consent manager rules after 12 months (13 November 2026); notice, security, breach, retention, rights and most other obligations after 18 months (13 May 2027). Summaries: Bar and Bench https://www.barandbench.com/view-point/meity-notifies-final-digital-personal-data-protection-rules-2025 ; SCC Online https://www.scconline.com/blog/post/2025/12/26/digital-personal-data-protection-rules-2025-key-highlights/ ; PIB explainer https://static.pib.gov.in/WriteReadData/specificdocs/documents/2025/nov/doc20251117695301.pdf
- Resend DPA: https://resend.com/legal/dpa
- RFC 8058 one-click unsubscribe: https://www.rfc-editor.org/rfc/rfc8058

## L1 to L5 (from SCOPE_U2 section 8)

| # | Pri | Question for the lawyer | Our position | Where |
|---|---|---|---|---|
| L1 | S | (a) Is the Update 1 claim-rate term (a fixed Bayesian formula with hand-set constants over per-offer claim and serve counts pooled across hosts) "inference only", outside API Terms 2.3.24 ("create, develop, train, fine tune, or improve any machine learning or artificial intelligence systems", including aggregate or derived data)? (b) Review U2 L5: the same question for the denominator of the consent-gated redemption term (WP20): `claims90d` are buyer actions on other merchants' Thank You pages, so the advertiser's learning consent may not cover them. If not, use the advertiser's own data only (TARGETING.md 7). | Inference: nothing is fitted; Shopify staff say inference-only uses are not restricted. Kill switch `ranking_performance_terms` gives a static ranking. If the lawyer disagrees, ship U2 with the flag off. | SCOPE_U2 1, 4.4 |
| L2 | **B** | (a) Is Merchant Terms section 6 valid "consent ... in the Merchant Agreement" under API Terms 6.2.6 for one reminder email? Is click-acceptance by a staff user enough, and is acceptance by existing installs via a Home card enough? (b) Does API Terms 2.3.17 (public apps must "automatically sync to the Merchant Store Admin the Customer Data set out in the guidelines") or App Store requirement 5.1.5 ("Return customer data collected through a Shopify hosted service to the merchant's Shopify admin") cover buyer emails typed on shoperks.in after a Thank You page link? We say no: shoperks.in is not Shopify hosted and the email is Shoperks' own first-party data. If yes, reminders (and arguably claim emails) need a different design before U2 ships. (c) Withdrawal mechanics for clause 6.4 (see HOST_TERMS_UPDATE.md implementation note). | Clause drafted; reminders only for hosts that accepted (`grants.customer_contact`). | host terms s.6; draft 018 |
| L3 | U3 | May the WP25 insights page split an advertiser's results by host category or host order-value band (context derived from other merchants' orders), given API Terms 6.2.8 (no transfer of data received from Shopify, "including anonymous, aggregate, or derived data") and 6.2.5 (no competitive benchmarking)? Note: Update 2 reports already show results grouped by host category (SCOPE_U2 3.6), so this question also covers the **Update 2** advertiser report. | Category bucket only, never names, only the advertiser's own offers. If not allowed, show per-offer totals only. | SCOPE_U2 3.6, 6.1 |
| L4 | U3 | Buyer "Personalise my rewards" under DPDP and API Terms 2.3.17 and 6.2.6. | Flag off; not described anywhere in U2 texts. | SCOPE_U2 6.2 |
| L5 | **B** | Advertiser Terms and the learning consent text: (a) is clause 7 plus the separate unticked box a valid merchant consent under 2.3.24 "solely with respect to Merchant Data of a specific Merchant Store"? (b) Is "never ranked lower for saying no" accurate enough given the neutral value equals a new offer's value? (c) Clause 2.3 (honour codes until expiry, including after the offer ends) and 9.1 (discounts left after uninstall): enforceable and fair to merchants? (d) Clause 5 (coupon lift test **on by default**, 5% of serves without a coupon, advertiser can turn it off): is default-on acceptable as a term of a free service, and is the buyer-facing disclosure in the privacy policy enough? (e) Trademark licence 2.5. (f) Liability cap and governing law (not yet in the Advertiser Terms; Merchant Terms s.9 and s.12 apply). | Drafted. | advertiser terms |

## DPDP Act 2023 and Rules 2025 items

| # | Pri | Question | Draft position |
|---|---|---|---|
| D1 | **B** | Notice under s.5 and Rule 3: is the claim-form text plus a linked privacy policy a valid notice ("separate from other information", itemised data, specific purpose, how to withdraw, how to complain to the Board)? Rule 3 applies from 13 May 2027, but s.5 is in the Act. Does the notice need to be shown before the checkbox rather than linked? | Consent text names the purpose; policy lists data, purposes, withdrawal, rights, Board complaint. |
| D2 | **B** | Valid consent under s.6: free, specific, informed, unambiguous, limited to necessary data. Is requiring email to claim a coupon "necessary" (the coupon is delivered on screen; the email is used to re-show it and stop duplicates)? Is the optional Name field (portal `nm`) defensible? We recommend removing it. | Two separate unticked boxes; reminder never a condition. |
| D3 | S | Withdrawal "with the ease comparable to giving" (s.6(4)): claim consent can only be withdrawn by email today. Is a self-serve delete link required? | Recommend a "Delete my email" link on the claim screen (WP18 follow-up). |
| D4 | S | Rights: access, correction, erasure, grievance, nominee (ss.11 to 14); Rule 14 allows up to 90 days, we promise 30 days. Is a named grievance contact required for a non-significant fiduciary (s.8(9): publish contact of a person who can answer questions)? | Policy says 30 days; grievance name and address are placeholders. |
| D5 | S | Children (s.9: verifiable parental consent for under 18s). The portal cannot verify age. Is "adults only, please do not enter your email if under 18" sufficient? | Drafted in the policy. |
| D6 | **B** | Registered postal address of SHOPERKS PRIVATE LIMITED must appear in the policy and in every reminder email (sender identity). | Filled 2026-12-11: L-2, 179/A DDA Flats, LIG, Kalkaji, New Delhi 110019 (policy, reminder footer, ROLLOUT_U2 secret). Lawyer to confirm it matches the MCA record. |
| D7 | S | Retention (s.8(7): erase when the purpose is served; Rule 8: keep processing logs at least one year). Do 12-month contact deletion, 13-month outbox deletion and 25-month events fit Rule 8's one-year log minimum? Verified order, redemption and attributed-order rows have no time limit in the drafts (kept until `shop/redact`). Set a fixed period? Is a hashed suppression list kept indefinitely acceptable? | Policy states current behaviour; recommend a 25-month limit on order rows. |
| D8 | **B** | Processors (s.8(2): only under a valid contract). Accept the Supabase, Vercel and Resend DPAs; confirm Resend's sending region and any onward sub-processors. | Resend listed as "outside India [region to be confirmed]". |
| D9 | S | Cross-border transfer (s.16: allowed unless the country is restricted by notification). Confirm no restriction applies to the Resend and Vercel regions. | No notification known to us; lawyer to confirm. |
| D10 | S | Breach (s.8(6), Rule 7: inform affected people without delay and the Board, detailed report within 72 hours). Is a written incident procedure needed now? Merchant Terms 4.7 promises merchant notice "without undue delay". | Draft sentence in the policy; no procedure document yet. |
| D11 | S | Roles: is Shoperks a data fiduciary for buyer emails and a processor for Shopify merchant data? Are the merchant (as fiduciary for its buyers) and Shoperks joint fiduciaries for the order data passed by the banner? | Policy and Merchant Terms 4 and 5 take the split position. |

## Shopify API Terms and App Store items (beyond L1 to L5)

| # | Pri | Question | Draft position |
|---|---|---|---|
| S1 | **B** | API Terms 6.1.2: Merchant Agreement must be presented, must say the developer is solely responsible, and (since 2025-01-01) must have no exclusivity or non-compete terms. Are Merchant Terms 1.2 and 2.3 enough? | Drafted. |
| S2 | S | API Terms 6.2.3: delete Merchant Data within 30 days of uninstall. Do daily totals kept after `shop/redact` count as Merchant Data? | Policy and terms say "within 30 days" and keep only totals that identify no store or buyer. |
| S3 | S | API Terms 6.3.2: "only use the approved pixels, tags, or other forms of tracking technologies made available by Shopify". Do the `/api/px` image beacon in the Thank You extension (U1) and the `sp` reference on the shop link (U2) count as tracking technologies? | Neither sets cookies or reads browser data; both carry a random id. Needs an opinion, and possibly a question to Shopify Partner Support. |
| S4 | S | API Terms 6.2.5 (no competitive benchmarking) and 6.2.8 (no transfer of derived data): confirm the advertiser report (totals for its own offers, host category buckets) is allowed. Links to L3. | |
| S5 | S | App Store 5.6.3 (no advertisements in checkout extensions) and 5.8.9 (no promotions outside the merchant's shop on the post-purchase page). Unchanged risk from v1; U2 adds no banner content. | Review notes prepare the answer. |
| S6 | S | Consumer Protection (E-Commerce) Rules 2020 and Consumer Protection Act 2019: is Shoperks an "e-commerce entity" for the rewards page (grievance officer, display of seller details)? Are coupon terms on the card (minimum spend, expiry) enough disclosure? | Not addressed in drafts. |
| S7 | S | Buyer terms: the U1 portal's consent text mentions "Terms" but none exist. Are buyer terms needed (coupon is issued by the brand, Shoperks not liable for the brand's refusal)? | U2 consent text names only the Privacy Policy. |

## Decisions the lawyer should know about (lead decisions, 2026-11-28)
- Default code validity 21 days (range 14 to 30); buyers get validity to validity + 7 days. (SCOPE_U2 says default 14; the texts follow the lead decision.)
- Coupon lift test on by default at 5% of serves; advertisers can turn it off. (SCOPE_U2 7.3 says opt-in, default off; the texts follow the lead decision.)
- Buyer personalisation off behind a flag; not described in any Update 2 text.
- Shoperks is free in Update 2; no pricing text outside the listing's pricing section.
