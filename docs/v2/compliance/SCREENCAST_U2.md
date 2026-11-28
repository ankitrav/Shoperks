# Update 2 screencast script (WP23)

Length: about 4 minutes. Screen recording at 1600x900 or larger, voice-over in plain English, no music needed. Show only the two review dev stores and test emails. Captions on. App Store requirement 4.5.3: show onboarding and every feature named in the listing.

| Time | Screen | Say |
|---|---|---|
| 0:00 to 0:15 | Store A admin, Shoperks Home | "This is Shoperks on a store that shows offers. After checkout, buyers can claim a coupon from another Shopify brand. Shoperks is free. In this update, brands can publish their own offers with single-use codes, and every reward is checked against the real order." |
| 0:15 to 0:35 | Store A, Shoperks onboarding Welcome step (fresh view or a second dev store) | "A new store picks its categories and accepts the Merchant Terms. The banner stays hidden until setup is done and offers are switched on." |
| 0:35 to 0:55 | Store A Settings, brand and category blocks | "The merchant controls everything: switch offers on or off, block any brand or category, or approve brands one by one." |
| 0:55 to 1:10 | Checkout editor, Thank you page, Shoperks app block | "The banner is an app block on the Thank You page, placed in the checkout editor." |
| 1:10 to 1:40 | Store B admin, Shoperks, turn on Publish offers | "Now a brand. Store B turns on Publish offers. It accepts the Advertiser Terms. The second box, using its own results to show its offers better, is optional and not ticked. Shopify then asks for permission to create discount codes; Shoperks only creates its own single-use codes." |
| 1:40 to 2:05 | Store B offer form | "The brand sets the discount, minimum spend, number of coupons and how long each code lasts, from 14 to 30 days. The coupon lift test is on by default: about 1 in 20 views show the brand without a coupon, so the brand can see how much its coupon adds. It can be switched off here. I have switched it off for this demo." |
| 2:05 to 2:30 | Store A storefront, checkout with test card 1, Thank You page banner | "Back on Store A, a buyer places an order. The Thank You page shows the rewards banner." |
| 2:30 to 3:00 | Rewards page, "Confirming your order" then offers, claim form | "The rewards page confirms the order with Store A, then shows offers that suit this store and this order. The buyer picks Store B's offer, enters their email and ticks the consent box. The reminder email box is separate and unticked; I will tick it to show it." |
| 3:00 to 3:20 | Code, "Use by" date, Copy, Shop now, Store B cart with discount | "The buyer gets a single-use code with the date it expires. Shop now opens Store B with the code already applied." |
| 3:20 to 3:35 | Store B checkout, discount shown, order placed; second attempt refused | "The discount applies at checkout. The same code cannot be used twice." |
| 3:35 to 3:50 | Store B offer page: codes used, orders from Shoperks | "Store B sees codes used and orders from its offer. Host stores appear only by category, and no buyer emails are shared with any store." |
| 3:50 to 4:05 | Reminder email in the test inbox (pre-triggered on staging or recorded earlier), unsubscribe link | "Because the buyer asked, Shoperks sends one reminder before the code expires, with a one-click unsubscribe. That is the only email." |
| 4:05 to 4:15 | Store A Settings, offers off | "And the merchant can switch offers off at any time. Thanks for reviewing Shoperks." |

Notes
- Do not show prices, earnings, billing or "pay per result" anywhere (nothing like that exists in Update 2).
- Do not show the advertiser learning consent as switched on by default, and do not show any "Personalise my rewards" panel.
- If the reminder email cannot be triggered on the review stores in time, record it on staging (`EMAIL_ALLOWLIST`) and say "recorded on our test setup".
- No em dashes in captions.
