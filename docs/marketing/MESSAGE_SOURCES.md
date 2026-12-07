# Shoperks message sources of truth (for the consistency check)

Every public claim about Shoperks must match what is live for that audience, and Shopify-facing copy wins any conflict. The weekly "Shoperks content desk" task checks all surfaces against this file. Update this file the same day anything below changes (a release, a listing edit, a pricing decision). Never use the em dash character.

## 1. What is live today (update on every release)

| Item | Live now | Since |
| --- | --- | --- |
| App on Shopify | v1 (extension only, scopes "", free, no billing, no redemption tracking). In App Store review since 2026-11-28 | 2026-11-28 |
| Update 1 (merchant controls, embedded admin) | Built, staging only | not live |
| Update 2 (unique codes, verified redemptions, order webhooks) | Built, staging only | not live |
| Pricing in force | Free for everyone | now |
| Pricing decided for later | Brand on the coupon pays 7% of each order made with its coupon (after discount, excluding GST and shipping); store showing coupons pays nothing | decided 2026-12-03, NOT in force |
| shoperks.in homepage | Copy matching the free v1 listing: hotfix (PR #2, 2026-12-03) plus consistency fixes (PR #3, 2026-12-07: removed repeat revenue, context-aware, measurable, get data). PR #1 = new message, parked until Update 2 and paid pricing are live (not just App Store approval) | 2026-12-07 |

## 2. Shopify App Store listing (as saved in the Partner Dashboard, 2026-11-28)

The live listing in the Partner Dashboard is the source of truth; this is a mirror. Reviewer-facing.

- **Subtitle:** Reward every buyer with an exclusive partner perk.
- **Introduction:** Reward every buyer on your Thank You page with an exclusive partner perk. Zero ad spend.
- **App details:** Shoperks adds a perks banner to your order confirmation (Thank You) page. The moment a customer completes checkout, they can claim an exclusive coupon from a curated partner brand. It is a genuine reward that makes your checkout feel more generous, with no discount on your own products. Shoperks is a cross-store rewards network built for D2C brands: the banner sends no customer data, shoppers opt in before claiming, and setup is one checkout block with no theme code.
- **Features:** 1. Perks banner on your Thank You page rewards every buyer after checkout. 2. Rewards are funded by partner brands, never discounts on your own products. 3. Reward customers you already have, with zero ad spend. 4. Privacy-first: no customer data leaves your store without explicit consent. 5. Live in minutes: add one checkout block, no theme code, no slowdown.
- **Pricing:** one public plan, Free.
- **Privacy policy:** https://www.shoperks.in/rewards-privacy.html . Support: shoperks.tech@gmail.com

## 3. Claims rules while v1 is live

Allowed anywhere: free; partner-brand coupon on the Thank You page; shoppers opt in; banner sends no customer data; no theme code; curated partners that sell something different; India-first.

Not allowed on any public surface (website, LinkedIn, Reddit, communities, press, decks) until the matching update is live and this file says so:
- Any charge or fee to merchants, "pay only on redemption", "commission", the 7% (allowed only in private 1:1 founder conversations, clearly labelled "planned pricing, not live")
- Redemption tracking, unique or single-use codes, verified redemptions (Update 2)
- Merchant controls: on/off switch, category or brand blocks, brand approval, analytics dashboard (Update 1)
- Coupon reminder or expiry emails to shoppers (not built)
- Host earnings or payouts (not decided)
- AI matching, personalisation, buyer profiles, "verified customers" (we do not profile buyers)
- "India's first", "guaranteed", negative claims about named competitors (ASCI)
- Anything implying Shopify endorses Shoperks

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
