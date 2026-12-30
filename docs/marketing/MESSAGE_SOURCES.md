# Shoperks message sources of truth (for the consistency check)

Every public claim about Shoperks must match what is live for that audience, and Shopify-facing copy wins any conflict. The weekly "Shoperks content desk" task checks all surfaces against this file. Update this file the same day anything below changes (a release, a listing edit, a pricing decision). Never use the em dash character.

## 1. What is live today (update on every release)

| Item | Live now | Since |
| --- | --- | --- |
| App on Shopify | v1 (extension only, scopes "", free, no billing, no redemption tracking). Submitted 2026-11-28; App Review paused it 2026-12-08 (ref 136827, item 2.2.1). NOT in review and NOT resubmitted as of 2026-12-22. Will be resubmitted as Update 1 + Update 2 together; put the real date here on the day it is submitted | 2026-11-28 |
| Update 1 (merchant controls, embedded admin) | In production since 2026-12-23 (`shoperks-rewards-7`), not approved by App Review yet. The admin says publishing offers is free in this version | not live |
| Update 2 (unique codes, verified redemptions, order webhooks) | In production since 2026-12-23, not approved by App Review yet. Launch flags: unique codes on; reminders, lift test, auto-apply links and targeting off | not live |
| App Store reviewer setup | Two development stores (Store A shows offers, Store B is the brand). No real partner brand is live, so never name one as a partner | decided 2026-12-15 |
| Pricing in force | Free for everyone | now |
| Pricing decided for later | Brand on the coupon pays 5% of each order made with its coupon (after discount, excluding GST and shipping); store showing coupons pays nothing. To be charged through Shopify billing (Update 3 plan, branch `plan/u3-billing`) | 7% decided 2026-12-03, lowered to 5% on 2026-12-24, NOT in force |
| shoperks.in homepage | Copy matching the free v1 listing: hotfix (PR #2, 2026-12-03) plus consistency fixes (PR #3, 2026-12-07: removed repeat revenue, context-aware, measurable, get data). PR #1 = new message, parked until Update 2 and paid pricing are live (not just App Store approval). PR #6 (search and link-preview text, "Get early access" buttons, app page tagline) is ready but not merged as of 2026-12-22, so previews still say "Turn Thank Yous into Repeat Revenue" | 2026-12-07 |
| Tagline on the rewards and app pages | Live: "Smarter offers. Zero ad spend." Replaced by "Partner perks. Zero ad spend." in PR #6 (app page) and in the Update 2 rollout (rewards page) | change ready 2026-12-22 |
| 12-month deletion of claim contacts | Promised on the privacy page. The daily purge job ships with Update 1 (migration 007). The production database dates from July 2026, so no claim is 12 months old before July 2027 | ships with Update 1 |

## 2. Shopify App Store listing (as saved in the Partner Dashboard, 2026-11-28)

The live listing in the Partner Dashboard is the source of truth; this is a mirror. Reviewer-facing. On the day Update 1 + 2 is submitted, replace this mirror with the listing text in `docs/v2/compliance/LISTING_DIFF_U2.md`. Open question for Ankit: the "Current (v1)" text in that file differs from this mirror; the Partner Dashboard decides which is right.

- **Subtitle:** Reward every buyer with an exclusive partner perk.
- **Introduction:** Reward every buyer on your Thank You page with an exclusive partner perk. Zero ad spend.
- **App details:** Shoperks adds a perks banner to your order confirmation (Thank You) page. The moment a customer completes checkout, they can claim an exclusive coupon from a curated partner brand. It is a genuine reward that makes your checkout feel more generous, with no discount on your own products. Shoperks is a cross-store rewards network built for D2C brands: the banner sends no customer data, shoppers opt in before claiming, and setup is one checkout block with no theme code.
- **Features:** 1. Perks banner on your Thank You page rewards every buyer after checkout. 2. Rewards are funded by partner brands, never discounts on your own products. 3. Reward customers you already have, with zero ad spend. 4. Privacy-first: no customer data leaves your store without explicit consent. 5. Live in minutes: add one checkout block, no theme code, no slowdown.
- **Pricing:** one public plan, Free.
- **Privacy policy:** https://www.shoperks.in/rewards-privacy.html . Support: shoperks.tech@gmail.com

## 3. Claims rules while v1 is live

Allowed anywhere: free; partner-brand coupon on the Thank You page; shoppers opt in; banner sends no customer data; no theme code; curated partners that sell something different; India-first.

Not allowed on any public surface (website, LinkedIn, Reddit, communities, press, decks) until the matching update is live and this file says so:
- Any charge or fee to merchants, "pay only on redemption", "commission", the 5% (allowed only in private 1:1 founder conversations, clearly labelled "planned pricing, not live")
- Redemption tracking, unique or single-use codes, verified redemptions (Update 2)
- Merchant controls: on/off switch, category or brand blocks, brand approval, analytics dashboard (Update 1)
- Coupon reminder or expiry emails to shoppers (not built)
- Host earnings or payouts (not decided)
- AI matching, personalisation, buyer profiles, "verified customers" (we do not profile buyers)
- "India's first", "guaranteed", negative claims about named competitors (ASCI)
- Anything implying Shopify endorses Shoperks
- "In App Store review" (paused since 2026-12-08; say "resubmitting soon" until section 1 has a real date)

Once Update 1 + 2 is live in production and section 1 says so, these become allowed: single-use codes, codes matched to orders, the on/off switch, brand and category blocks, and brand approval. Fees and the 7% stay out until paid pricing is live. Reminders stay out until their launch flag is on.

## 4. Surfaces to check

| Surface | Where | How the agent checks |
| --- | --- | --- |
| Website homepage | https://www.shoperks.in/ | Fetch with a cache-busting query (e.g. `?v=<date>`) |
| Rewards portal | https://www.shoperks.in/rewards.html | Fetch; check visible copy and consent text |
| Privacy page | https://www.shoperks.in/rewards-privacy.html | Fetch; must match what the code collects |
| Merchant app page | https://www.shoperks.in/app.html | Fetch |
| App Store listing | apps.shopify.com (public once approved; until then the mirror in section 2) | Fetch the public page when it exists |
| Draft website changes | open PRs in github.com/ankitrav/shoperks-website | Read the diff; flag claims that would be untrue on merge |
| Content queue drafts | https://claude.ai/artifact/N8sKzmZiNXZDsRrbTrNA2b | Read the week's drafts |
| LinkedIn, Reddit, communities | Not readable by the agent | Ankit pastes anything he posted into the content queue under "Posted"; the agent checks it |
