# Screencast script for the resubmission (2026-12-24)

Replaces `compliance/SCREENCAST_U2.md`. Length 4 to 5 minutes (Shopify asks for 3 to 8). Upload to YouTube as **Unlisted**.
Record the browser window only, at 1600x900 or larger. English voice, or on-screen captions.

**Never show:** the storefront password, card entry close up, your email inbox, other tabs, Supabase.
Log in to both storefronts and close other tabs BEFORE you press record.

Stores: Store A = Shoperks (`shoperks-dtpxf0et`), Store B = Shoperks Partner Demo.

| # | Show | Say |
|---|---|---|
| 1 | Tab 1: Store A admin, Shoperks > Offers on my store (not Home: it still lists old "(Demo)" brands) | "This is Shoperks. After checkout, buyers can claim a single-use coupon from another Shopify brand. The app is free." |
| 2 | Same page: point at the switch, the category boxes, a brand's Block button | "The merchant is in control. They can switch offers off, hide categories, or block any brand." |
| 3 | Settings > Checkout > Customize > Thank you page: point at the Shoperks Perks Banner block | "The banner is an app block on the Thank you page, added in the checkout editor." |
| 4 | Store B admin, Shoperks > My offers: point at the live 15% offer, then click Create offer and scroll the form, then Cancel | "A brand publishes an offer here. It sets the discount and how long each code works." |
| 5 | Store B admin > Discounts: open the top "Shoperks: 15% off at Shoperks Partner Demo" marked Active with 100 codes, show the codes | "Shoperks creates it as a real Shopify discount, using the Discount API. Every buyer gets their own single-use code." |
| 6 | Store A storefront: add a snowboard, check out with test card 1, Thank you page | "Now a buyer places an order. The reward banner appears on the Thank you page." |
| 7 | Click View my rewards, pick the 15% offer, enter buyer@example.com, tick the box, claim | "The buyer picks an offer, enters an email and gives consent. Shoperks checks the real order before it gives a code." |
| 8 | The code. Click Copy, then Shop now | "The buyer gets a single-use code with its end date." |
| 9 | Store B storefront: add one snowboard, address in India, paste the code, show 15% off, pay | "At the brand's store, the code takes 15% off." |
| 10 | New checkout on Store B, paste the same code: "usage limit" message | "The same code cannot be used twice." |
| 11 | Store B admin > Discounts: reload; the Shoperks discount your code came from shows one more use. Then Shoperks > My offers: Used | "The brand sees the code used in Shopify, and the result in Shoperks. No buyer emails are shared." |
| 12 | Store A > Shoperks > Offers on my store: switch offers off, then on again | "The merchant can turn offers off at any time. Thank you for reviewing Shoperks." |

After recording: switch offers back ON in Store A and save. Check the video plays in a private window.
