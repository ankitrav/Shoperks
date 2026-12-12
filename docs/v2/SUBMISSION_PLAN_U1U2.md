# Submission plan: Update 1 + Update 2 together (after the 2026-12-09 pause)

Written 2026-12-08. Branch `release/u1u2-submission` (from `v2/integration`). Nothing in this file has been run against production.

## 1. Why this plan exists

App Review paused Shoperks on 2026-12-08 until 2026-12-09 (reference 136827) for requirement **2.2.1 Use Shopify APIs**:
"claiming an offer does not generate an actual discount code via the Discount API. When checking Discounts in Shopify Admin, no corresponding discount code exists."
5.6.3 (advertisements) was not raised. v1 has scopes `""` and hands out a brand's shared code typed into Shoperks, so it cannot pass 2.2.1 unchanged.
Each repeat failure lengthens the cooldown, so the next submission must fully answer 2.2.1. The pause end is the earliest resubmission date, not a deadline.

U1 and U2 were planned as separate updates after v1 approval. They now go to review together as one version:
- **U1** (merchant controls): embedded admin in Shopify (App Bridge, session tokens, token exchange, Admin GraphQL API). Fixes 2.1.3 before it is raised.
- **U2** (real coupons): brands publish offers; Shoperks creates a Shopify code discount with single-use codes on the brand's store (`write_discounts`, optional) and confirms each claim against the real order (`read_orders`, protected customer data Level 1). This is the 2.2.1 fix.

## 2. Build and test status (2026-12-08)

`scripts/test-all.sh` on `release/u1u2-submission`, all local, nothing touched Supabase, Shopify or Vercel:

| Suite | Result |
|---|---|
| backend (migrations, admin, DB) | 227/227 |
| api (portal, claims, unique codes, webhooks) | 311/311 |
| extension (Thank You block) | 43/43 |
| ui (admin and portal screens, typecheck, bundle budget) | 117/117 screens, JS 32.5 KB gzip |
| e2e (install to claim to redemption flows) | 18/18 |

Changes on the branch: production `shopify.app.shoperks.toml` switched to profile U2 (`read_orders`, optional `write_discounts`, order and refund webhooks with `include_fields`, no PII fields); toml tests now assert profile U2 in both apps; `compliance/REVIEW_NOTES_U2.md` updated with the Discount API wording, a "Store B admin > Discounts" step and the 2.2.1 feedback-card reply.
Already proven on real staging stores (docs/v2/SPIKES.md, 2026-12-03): U1 checks pass; full U2 loop (webhook-verified claim, unique code, single use, redemption matched).
Parked, not in this submission: `fallback/5.6.3-merchant-reward` (use only if a reviewer raises 5.6.3).

## 3. Gates (all green before the production rollout)

| # | Gate | Owner | Done when |
|---|---|---|---|
| G1 | **Protected customer data Level 1** for the production app | Founder, today | Dev Dashboard > Shoperks > Settings > Access requests > Protected customer data: Level 1, no protected fields, answers from `compliance/PCD_LEVEL1.md`. **Done 2026-12-11** (saved, badge "Draft", 9 of 9). Saved is what Shopify needs for development stores; it reviews the request together with the app submission. Real (non-development) stores get order data only after that approval. |
| G2 | **Legal items marked B** (`compliance/LEGAL_REVIEW.md`: L5, D1, D2, D6, D8, S1, wording parts of L2) | Founder + lawyer | **Changed 2026-12-12 (founder):** the submission does not wait for the full review. Before publishing: founder (or lawyer step 1) confirms Merchant Terms 9.1 and 12.1 and D1, D2, S1; full review before charging brands. Then: texts final; DRAFT lines removed; `node scripts/consent-hash.mjs --check` passes; texts published; `"published": true` in `legal-docs.lock.json`. D6 (registered address) and D8 (accept Supabase, Vercel, Resend DPAs) are founder actions. |
| G3 | **Supabase Pro** with point-in-time recovery | Founder | **Done:** org on Pro (checked 2026-12-12). Point-in-time recovery left off by founder choice (from USD 100/month) until there is revenue. |
| G4 | **Store B** (brand store for the reviewer) | Founder | A production development store in org 225802774 with the live app installed, Publish offers on, Advertiser Terms accepted, `write_discounts` granted, one approved offer (validity 21 days, lift test OFF on this offer). Store A = `shoperks-dtpxf0et.myshopify.com`. Staff logins for both without 2FA prompts. |
| G5 | **One real partner brand** live (ROLLOUT_U1 H3) | Founder | In case review uses a non-development store. This is a real brand's deal entered by Shoperks staff (ROLLOUT_U1 H3), not a brand install: an unapproved public app can only be installed on development stores. |
| G6 | **Merge** `release/u1u2-submission` into `v2/integration` | Founder | After review of the diff. |

## 4. Production rollout (one person, in order, checking each step)

1. ROLLOUT_U1 sections 1 to 7: secrets, migrations 001 to 012, functions `gdpr` `webhooks` `jobs` `admin`, Vercel admin and portal, app deploy, api v6. Skip any step already live.
2. ROLLOUT_U2 sections 3 to 8: Vault secrets, migrations 013 to 022, `t_legal_doc.sql`, functions, Vercel portal v2 and admin, api v7.
3. ROLLOUT_U2 section 9: `cd shopify-app && SHOPERKS_CONFIRM_PROD=shoperks-rewards npm run deploy:prod` with this branch's toml (already profile U2; needs G1 saved).
4. ROLLOUT_U2 section 10: re-add the Thank You block on Store A (CLAUDE.md lesson 2) and run the U1 regression.
5. ROLLOUT_U2 section 11.1 only: flag unique codes on for Store B's offer. Keep targeting, lift test, advertiser learning, expiry reminders OFF for review (fewer moving parts; reminders also need L2).
6. Re-run the IP allowlist "Test against recent traffic" on the production app after the first Admin API calls: AS16509, AS14618, India and United States must show 0 blocked, including token exchange.
7. Walk the review notes yourself on Store A and Store B, steps 1 to 14. Confirm the claimed code appears under Store B admin > Discounts and is refused on second use.

## 5. Submission day

1. Record the screencast (`compliance/SCREENCAST_U2.md`), keeping the host flow first: onboarding, categories, block, brand controls, a buyer claiming, then Store B > Discounts showing the code, then a checkout using it, then the second use refused.
2. Partner Dashboard > App submission: paste `REVIEW_NOTES_U2.md` section 2 into Testing instructions (fill every `<...>`).
3. On the 2.2.1 feedback card: paste section 2b and attach the screencast. Answer every other card in the same pass.
4. Listing: update per `compliance/LISTING_DIFF_U2.md` (wording: partner offers, partner brands; India stated as the geography; free).
5. Submit. Do not change production while the version is in review (ROLLOUT_U2 R6).

## 6. Timeline

| Date | Step |
|---|---|
| 2026-12-08 | G1 applied. G2 lawyer review started. G3 checked. |
| 2026-12-09 | Pause ends (earliest resubmission). Not a target: submit only when section 3 is green. |
| G1 + G2 done, plus 1 day | Production rollout (section 4), Store B set up, walk-through passed. |
| Rollout + 1 day | Screencast, listing, submit (section 5). |

The two unknowns are Shopify's PCD approval time and the lawyer's turnaround. Everything else is about two working days.

## 7. Risks and answers

- **5.6.3 raised this time:** answer on the card with `compliance/SHOPIFY_SUPPORT_2026-12-07.md` and resubmit with `fallback/5.6.3-merchant-reward` in the same pass. Support ticket 72710436.
- **Reviewer checks Discounts on Store A:** the notes say Store B, twice, and explain why.
- **Deploy refused over protected customer data:** staging deployed after Level 1 was saved (SPIKES 2026-12-03), and Shopify's docs say saved access works on development stores without review. If production still refuses, nothing breaks: ask Partner Support (ticket 72710436 thread) and do not submit until it deploys.
- **Token exchange blocked by the IP allowlist:** caught in section 4 step 6 before submission.
- **Rollback:** production v1 behaviour returns by redeploying the previous app version from the Partner Dashboard and turning flags off; data migrations are additive.
