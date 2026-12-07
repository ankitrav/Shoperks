# Shopify support answer, IP allowlist status and 5.6.3 plan (2026-12-07)

Follows `SHOPIFY_RULES_AUDIT_2026-12-03.md` (F1, F2, Q1, Q2). Nothing here is an App Review decision.

## 1. IP allowlist (F2): configured

Set by the founder in the Dev Dashboard on 2026-12-07, on both apps:

| App | Dev Dashboard app id | Policy | ASNs | Countries | Test result |
|---|---|---|---|---|---|
| Shoperks Dev | 453141069825 | Allow listed IPs and networks | AS16509, AS14618 | India, United States | 0 requests would be blocked (last 30 days; includes the 2026-12-03 staging calls `ShoperksBulkAdd`, `ShoperksBulkStatus`) |
| Shoperks (production, in review) | 395438718977 | Allow listed IPs and networks | AS16509, AS14618 | India, United States | No Admin API requests in 30 days (expected: v1 makes none) |

Why these values: every Admin API call in v2 comes from Supabase Edge Functions (`supabase/functions/_shared/shopify.ts`, `tokens.ts`). Supabase says Edge Functions have no static egress IPs, run on AWS, and execute in the region closest to the caller (https://supabase.com/docs/guides/functions/regional-invocation), so a webhook-triggered call can leave from a US region.

Open points:
- Token exchange: Shopify could not confirm whether token-exchange requests are checked. Re-run "Test against recent traffic" on Shoperks Dev after a staging run that loads the embedded admin.
- Merchants outside India and the US: an embedded admin load from, say, Europe may run in an EU region and be blocked by the country limit. Before onboarding non-India merchants, either pin functions to `ap-south-1` (`forceFunctionRegion` on webhook URLs, `x-region` in the admin client) or add those countries.
- Add to ROLLOUT_U1 and ROLLOUT_U2 as blocker R9: "IP allowlist re-tested against recent traffic on the production app; 0 blocked."

## 2. Shopify Partner Support answer (support chat bot, 2026-12-07, summary)

- ASN plus country restriction is a supported approach for dynamic serverless egress. Country matching uses the source IP location in MaxMind data. AWS uses several ASNs: verify actual traffic with "Test against recent traffic" before enforcing. Static IPs are tighter but not required.
- For a version that makes no Admin API calls, the "Block all requests" policy also meets the requirement; change it before deploying an API-calling version.
- Token exchange: published docs cover GraphQL and REST Admin API requests made with the app's tokens; no verified answer for the token-exchange endpoint.
- 5.6.3: "I would treat the partner-brand coupon block as a compliance risk under 5.6.3, even without Shoperks branding or payments." The published wording gives no exception for merchant approval, unpaid placements or no revenue share. Removing third-party promotional content from the checkout extension is the clearest fix; moving it to a separate storefront experience is an alternative to evaluate, not a guarantee.
- The bot states this is guidance grounded in published requirements, not an App Review approval or exception.

## 3. Precedents found the same day (listed apps doing the same pattern)

- Aftersell Post Purchase Upsell (developer: Rokt), https://apps.shopify.com/aftersell: "Rokt Thanks: earn up to $0.80 per order with premium offers on your confirmation page", offers from Disney+, Nike.
- Rebuy Monetize (Rebuy, help article dated 2026-10-22), https://help.rebuyengine.com/en/articles/11204799-rebuy-monetize-overview-and-faqs-for-shopify-merchants: third-party offers from ad partners and direct advertisers (Hulu, Apple, Chime, Capital One) on the Thank You and Order Status pages through an app block; merchants earn payouts 45 to 60 days after interactions; merchants cannot choose specific offers.
- Shopify itself shows "Shop ads and upsells" on the order status page (Thank You block target docs), and runs Shop Campaigns (paid acquisition across Shop and other placements).

Reading: the bot reads the heading literally, but two established listed apps run paid third-party offers on the same surface, one with merchant payouts and less merchant control than Shoperks. Either they have arrangements with Shopify, or App Review applies 5.6.3 to self-promotion (as the body text says). Unknown which. Only App Review can settle it.

## 4. Draft reply to App Review (NOT sent; founder sends on the review thread)

Subject: Shoperks: question on requirement 5.6.3 before your decision

> Hello App Review team,
>
> Thank you for reviewing Shoperks. Before you reach a decision, we would value your guidance on requirement 5.6.3, so we can fix anything in one pass.
>
> Shoperks adds a Thank You page block that the merchant places in the checkout editor. It shows the store's thank-you reward: a link where the buyer can claim one coupon from a partner brand. The merchant decides whether the block appears, chooses categories, can block any brand or category, and can require approval of each brand. The block carries no Shoperks branding, does not promote our app or other apps, and does not ask for reviews. The version in review is free and no money changes hands.
>
> Partner Support told us this could be read as an advertisement under 5.6.3. We also see listed apps that show third-party brand offers on the Thank You and Order Status pages, so we would like to understand where the line is. Could you tell us:
>
> 1. Is a merchant-controlled partner coupon on the Thank You page acceptable under 5.6.3?
> 2. If not, which change would make it acceptable: for example, showing only the merchant's own reward text in the block (no partner brand names or logos) with partner coupons on the linked page, requiring the merchant to approve every brand, or a different surface such as customer account pages?
>
> We are happy to change the extension before approval. Thank you for your help.
>
> Ankit, Shoperks

## 5. Fallback if App Review rejects on 5.6.3 (decide before resubmitting)

Ordered from least to most change. Each needs the founder's decision; none is built.

1. Merchant-reward block: the extension shows only the host merchant's own wording ("A thank-you gift from <store>: claim it here"), no partner brand names, logos or offer details. Partner coupons appear only on the Shoperks page after the click. Still arguably promotion by proxy; ask App Review before relying on it.
2. Merchant approval of every brand by default (manual approval on, not optional), plus a per-order cap of one offer. Strengthens 5.6.2 "full control over promotional content".
3. Move the entry point out of checkout extensions: customer account order page (no ad rule for customer account extensions found in the App Store requirements on 2026-12-07; check again before building), and a link the merchant pastes into their own order confirmation notification (merchant content, not an app surface).
4. Last resort: keep the partner network for merchants who install the app for the admin and redemption side, and deliver partner offers only through the merchant's own channels.

Resubmission rule (F9): cooldowns grow with each rejection. Answer every reviewer point in one resubmission, and fix 2.1.3 (merchant UI, U1 embedded admin) in the same pass if it is raised.

## 6. Outcome of the human Partner Support chat (2026-12-07, later the same day)

The founder asked the section 4 question through Partner Support (human agent, after the bot) and shared screenshots of the live block and the rewards page. Answer, summarised:
- The Thank You block falls under checkout extension requirement 5.6.3, not section 5.8 (5.8 is for separate post-purchase upsell apps).
- The block does not appear to promote the app or ask for reviews. Whether a link to partner-brand coupons counts as an "advertisement" under 5.6.3 is for App Review to decide.
- Support cannot pre-approve the current flow or confirm that any change makes it acceptable: "A thank-you gift from [store]" wording, removing partner references, approval of every brand, or customer account pages. Free or no revenue share is not a documented exemption. Similar offers in other listed apps do not establish approval for Shoperks.
- No withdrawal or extra step needed: App Review's decision arrives in the Partner Dashboard. If a requirement is raised, ask about the proposed adjustments on that feedback item when resubmitting; the reviewer sees those questions directly.
- The support agent noted that the current block keeps partner names and logos outside checkout (general reward message only).
- Ticket 72710436 (Shopify Support, advisor Bea B., summary email 2026-12-07 02:56 EST). Replying to that email reopens the same case.
- The summary email adds: keep the submission active; watch the Partner Dashboard; on any flagged item, use that feedback card to ask about the store-gift wording, brand approval or customer account placement, and resubmit with every card answered (a screencast can go on the card). Keep a walkthrough of the full buyer journey (Thank You banner, rewards page, merchant category and brand-approval controls) ready for reviewers. Document the free version and the future paid model (pricing, revenue share) as separate designs and check each against the App Store requirements.

Decision: keep the version in review unchanged and wait for App Review. If 5.6.3 is raised, resubmit once with the fallback below and ask about it on the feedback item.

## 7. Fallback build (ready, not shipped)

Branch `fallback/5.6.3-merchant-reward` (from `v2/integration`, commit fc6b1c8). Not merged, not deployed.
- Option 1: Thank You block default copy is the store's own gift ("A thank-you gift from <store> 🎁", "Thanks for your order. Your gift is ready to claim.", "Claim my gift"). No partner wording in checkout; merchant setting descriptions say the same; admin preview matches.
- Option 2: migration 023 adds flag `merchant_approval_default` (seeded OFF). While on, new hosts start in manual brand approval. Independently of the flag, a host in manual mode with no allowed brand is not live, so the banner stays hidden instead of linking to an empty rewards page; the admin warns the merchant. One claim per order was already enforced.
- Tests: backend 229 of 230 pass (the failing one predates this branch: it expects the staging toml to still carry U1 scopes); extension 44 of 44; admin typecheck and build pass. The admin browser check could not run in the cloud session (blocked network).
- Before shipping: rebuild the admin bundle (`npm --prefix admin-app run build`, output in `portal-site/app` is committed), apply migration 023, and deploy the extension through the guarded scripts only.
