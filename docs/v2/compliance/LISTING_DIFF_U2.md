# Listing copy diff, Update 2 (WP23)

Base: the current listing in `docs/SHOPIFY_SUBMISSION.md` step 5 (v1). Rules: SCOPE 4.6 (nothing reads as off-platform charging; no amounts outside the pricing section), App Store requirements 4.2.2 and 4.2.3 (pricing only in the pricing details section, never in images), 4.3.3 (no stats, guarantees, "first", "best", "only"), 4.3.7 (no reviews or testimonials), and WP23 acceptance (nothing describes a feature not in Update 2). Shoperks is **free** in Update 2.

| Field | Current (v1) | Update 2 | Why |
|---|---|---|---|
| Name | Shoperks: Thank You Page Rewards | unchanged | |
| Tagline | Post-purchase partner offers | Thank You page rewards from partner brands | Plain words; no claims. |
| Short description | "Turn your Thank You page into a revenue moment, customers claim exclusive partner-brand offers after checkout, and your store gets featured across the network. Zero ad spend." | "Show a thank-you reward after checkout: buyers claim a single-use coupon from a partner brand. Or publish your own offer and reach buyers on other Shopify stores." | "revenue moment" and "Zero ad spend" imply money outcomes (4.3.3); "featured across the network" is now the explicit Publish offers feature. Also removes the em dash. |
| Pricing details | Free (launch offer for founding brands) | Free | "launch offer" hints at a future charge; Update 2 has no pricing. The only place pricing may appear. |
| Privacy policy URL | `https://uaokecumrzewyrtxzxov.supabase.co/functions/v1/portal/privacy` | `https://www.shoperks.in/rewards-privacy.html` | The Supabase URL serves text/plain (CLAUDE.md lesson 6); publish the Update 2 text first. |
| Support email | support@shoperks.com | shoperks.tech@gmail.com | Company support address. |
| Category | Marketing > Upsell/cross-sell | unchanged (check that the listing category still exists in the Partner Dashboard). | |

## Feature list (key benefits, new or rewritten)
1. **Rewards your buyers can use.** "After checkout, your Thank You page shows a reward. Buyers pick a coupon from a partner brand and get their own single-use code."
2. **You stay in control.** "Switch offers on or off any time. Block brands or whole categories, or approve each brand first. Brands in your own category stay hidden unless you allow them."
3. **Publish your own offers (new).** "Set a discount, a minimum spend and how long codes last. Shoperks creates single-use codes on your store and shows your offer to buyers on other stores, never on stores that block you."
4. **See real results (new).** "See codes used and orders from your offers, with an optional test that shows what your coupon adds."
5. **Privacy first.** "Buyers share their email with Shoperks only if they choose to. It is never shared with any store."

Not allowed in the listing (checked): prices or amounts, "earn", "get paid", "pay per result", "commission", "billing", payouts, bank or UPI words, "only pay when", percentages or uplift numbers, buyer personalisation, insights page, AI or machine learning claims.

## Screenshots (1600x900, no pricing text in images)
1. Thank You page with the reward banner (Store A).
2. Rewards page with offer cards showing "Use within 21+ days".
3. Claimed code with "Use by" date, Copy and Shop now.
4. Store B offer form (discount, minimum spend, validity 14 to 30 days, lift test switch).
5. Merchant settings (offers on/off, brand and category blocks).

## In-app strings that conflict with "free" (for WP8 and WP11 owners, not listing copy)
`docs/v2/ux/UX.md` still has prototype pricing copy that must not ship in Update 2:
- 4.3 first-run text "You pay only when someone uses your code." Replace with "Show your deals to buyers on other shops. Publishing offers is free."
- Home tile "You spent" (advertiser) and "You earned" (host): hide in Update 2.
- `bill.none` "No charges. You only pay if you publish offers." Replace with "Shoperks is free." or remove the billing screen.
- A2 assumptions (host reward per claim, advertiser pays 10%): Update 3 only.
