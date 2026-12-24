# Update 2 review notes for Shopify App Review (WP23)

Paste section 2 into "Testing instructions". Fill every `<...>` before submitting. Shoperks stays free; there are no charges to test.

> **Superseded for the form (2026-12-24).** Shopify's form now says not to provide logins for Shopify test stores, limits the
> instructions to 2800 characters and wants the video on YouTube (3 to 8 minutes, no credentials visible). Paste
> `docs/v2/submission/testing_instructions.txt` instead of section 2. The reviewer works from their own store, so
> `docs/v2/submission/review_mode_on.sql` hides the demo brands and approves test stores' offers automatically.
> Run `review_mode_off.sql` right after approval. No staff logins are needed.

## 1. Before submitting (Shoperks side, not for the reviewer)
- Two **production** development stores in Partner org 225802774, both with the live app installed:
  - Store A (shows offers): `shoperks-dtpxf0et.myshopify.com`, visitor code `utwewm` (CLAUDE.md lesson 8), category Clothing, Shoperks banner placed on the Thank You page (re-add after every deploy: CLAUDE.md lesson 2), offers on, new Merchant Terms accepted.
  - Store B (publishes offers): `shoperks-partner-demo.myshopify.com` ("Shoperks Partner Demo", set up 2026-12-23), store password `<code>` (Online Store > Preferences), currency USD (must match Store A, or the offer never shows), Publish offers on, Advertiser Terms accepted, `write_discounts` granted, one approved offer in category Shoes (or another category with an affinity row for Clothing), validity 21 days (the lift test is not offered in this version, so every review order can claim a coupon). Link mode will be `copy`: a development store's password page blocks /discount/ links (SPIKES U2-4), so the reviewer pastes the code at checkout.
- Staff accounts for the reviewer on both stores without 2FA challenges (App Store requirement 4.5.5), or collaborator access as Shopify asks.
- Supabase on Pro (CLAUDE.md lesson 5). Flags for review (SUBMISSION_PLAN_U1U2.md section 4 step 5): unique codes ON; targeting, lift test, advertiser learning, expiry reminders OFF.
- No real brand needed (founder 2026-12-15): the reviewer uses Store A and Store B, both development stores. Store B's offer comes from a real app install (not a demo brand), so it shows on any host. Until protected customer data is approved, order data reaches development stores only, so a non-development store could not verify a claim anyway.
- Screencast uploaded (SCREENCAST_U2.md).

## 2. Testing instructions (paste)

```
What changed in this version (answer to 2.2.1 "Use Shopify APIs", review reference 136827)
- Coupons are now real Shopify discounts created with the Discount API. When a brand publishes an offer, Shoperks creates a code discount named "Shoperks: 15% off at Shoperks Partner Demo ..." on the brand's own store (discountCodeBasicCreate, then discountRedeemCodeBulkAdd for single-use codes). Each claim gives the buyer one of those codes. The discount and its codes are listed in the brand's Shopify admin under Discounts (step 10 below).
- An embedded admin inside Shopify (App Bridge, session tokens, Admin GraphQL API): setup, on/off, categories, brand controls, results.
- Brands can now publish their own offers. Shoperks creates single-use codes on the brand's store (optional write_discounts scope, asked only when "Publish offers" is turned on).
- Rewards are confirmed against the real order before a code is given (read_orders, Level 1 protected customer data, no customer fields).
- The buyer copies the code and pastes it at the brand's checkout.
- Brands see orders and codes used for their own offers. Shoperks is still free.

Two test stores are used: Store A shows offers, Store B publishes them. Both are development stores. Please test on these two stores: until protected customer data access is approved, Shopify sends order data only to development stores, and Shoperks confirms every order before it gives a code. If you also install Shoperks on your own development store, use a store that sells in USD, pick a category other than Shoes during setup and add the block to the Thank You page; the Store B offer will appear there too.
Store A: https://shoperks-dtpxf0et.myshopify.com  (storefront password: utwewm)  admin: <staff login>
Store B: https://shoperks-partner-demo.myshopify.com  (storefront password: <code>)  admin: <staff login>
Test card on both stores (Bogus Gateway): card number 1, any future expiry, any 3-digit CVV, any name.

A. Showing offers (Store A)
1. Open Store A admin > Apps > Shoperks. Home shows setup complete and "Offers on".
2. Settings > Checkout > Customize > Thank you: the "Shoperks" app block is already placed. (If it is missing, Add app block > Shoperks > Save.)
3. Open the Store A storefront, enter the password, add any product to the cart and check out with card 1.
4. On the order confirmation page you will see the rewards banner. Click "View my rewards".
5. The Shoperks rewards page (www.shoperks.in) lists offers from other brands, including the Store B offer, and "Shoperks Partner Demo" says "At least 21 days to use it after you claim". If you see "Confirming your order with the store...", wait a few seconds; it confirms the order with Store A first.
6. Pick the Store B offer ("15% off at Shoperks Partner Demo"; one coupon per order), enter any email you control, tick the consent box. Click Claim.
7. Your single-use code is shown with "Use by <date>", a Copy button and "Shop now".

B. Using the code (Store B)
8. Click Copy, then "Shop now". You land on the Store B storefront: enter the password above, add one snowboard (not "The Complete Snowboard", which has its own sample discount), and at checkout enter a delivery address in India or Canada (Store B delivers only there) and paste the code in the discount field. Pay with card 1. The discount is shown at checkout.
9. Try the same code again on a second order: Shopify refuses it: "This discount has reached its usage limit".
10. Store B admin > Discounts: open the discount named "Shoperks: 15% off at Shoperks Partner Demo ...". The code you claimed is in its list of codes, with one use recorded after step 8. (The discount lives on Store B, the brand's store, because it is Store B's discount. Store A, the store showing the offer, has no discount to show.)

C. What the merchants see
10b. Store B admin > Apps > Shoperks > My offers > the offer: within about 10 minutes, "Codes used: 1" and "Orders from Shoperks: 1". Only totals; no buyer emails and no Store A name are shown (host stores appear by category only).
11. Store A admin > Apps > Shoperks > Home: the claim appears as verified.

D. Turning things off
12. Store A > Shoperks > Settings: switch offers off and place another order: no banner. Switch back on.
13. Store B > Shoperks > Settings: "Use my own offers' results" is an optional consent, off unless ticked; publishing works either way.

Scopes
- read_orders: confirm a reward comes from a real order before a single-use code is issued, and count orders on a brand's store that used a Shoperks code or link. Fields limited with include_fields; the landing page is reduced to our reference number before storage.
- write_discounts (optional): create and remove Shoperks' own single-use codes for offers the merchant publishes.
Privacy: GDPR webhooks (customers/data_request, customers/redact, shop/redact) are HMAC-verified. Buyer emails are typed by the buyer on www.shoperks.in after consent and are never shared with any store.
Pricing: free. No charges, no billing screens.
Contact: shoperks.tech@gmail.com
```

## 2b. Reply on the 2.2.1 feedback card (paste, attach the screencast)

```
Thank you for the feedback. This version uses the Shopify Discount API: when a brand publishes an offer,
Shoperks creates a code discount with single-use codes on the brand's own store (optional write_discounts
scope). Each claim gives the buyer one of those codes, after the order is confirmed through the Admin API
(read_orders).

To check it: claim an offer on Store A's Thank You page, then open Store B admin > Discounts. The discount
"Shoperks: 15% off at Shoperks Partner Demo ..." lists the claimed code. It applies at checkout on Store B and is refused on a
second use. Steps 1 to 10 in the testing instructions and the attached screencast show the full flow.
This version also adds an embedded admin (App Bridge, session tokens, Admin GraphQL API).
```

## 3. Likely reviewer questions (prepared answers)
- **"Are partner offers on the Thank You page advertising (5.6.3)?"** The banner has no Shoperks branding, the merchant controls it fully (on/off, block brands and categories, approval mode) and the copy is framed as the store's thank-you reward. This version adds no new banner content (only an internal environment key).
- **"Why do you email buyers?"** We don't in this version. The Merchant Terms (section 6) already ask the merchant's consent (API Terms 6.2.6) for a future, optional reminder: one email per coupon, only to buyers who tick a separate box, with one-click unsubscribe. It will be switched on only in a later version.
- **"Do you use order data for ML?"** No. Ranking is a fixed, hand-written formula. A brand's own results are used only with that brand's opt-in consent.
- **"Why does the link carry a parameter?"** It is a random reference per offer view so the brand's order can be matched to the Shoperks offer; it carries no personal data.
