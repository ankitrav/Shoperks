# Access scope justifications, Update 2 (WP23)

Config (SCOPE_U2 3.2): `scopes = "read_orders"`, `optional_scopes = ["write_discounts"]`. Not requested: `read_all_orders`, `read_customers`, `read_products`, `write_orders`, any protected customer fields.
Rules: API Terms 2.3.14 (only what the app needs); App Store requirement 3.2 (request only necessary scopes; `read_all_orders` needs a demonstrated need).

## read_orders (required)

Short text (Dev Dashboard and review form):
> Shoperks reads orders for two features merchants can see in the app. 1) Verified rewards: before a buyer gets a single-use partner coupon, we confirm the order exists on the store that showed the offer, so made-up orders cannot take coupons. 2) Results for brands that publish offers: we detect when a Shoperks coupon or Shoperks link leads to an order on the brand's store, so the brand sees real orders in its report. We read only order id, time, totals, currency, payment status, cancellation, refunds, discount codes and the landing page, which we reduce to our own reference number before storing it. We never read customer names, emails, phones or addresses.

Where the merchant sees it: Home and Offers screens show "verified claims"; advertiser offer pages show "codes used" and "orders from Shoperks".
Why not less: the Thank You extension cannot prove an order is real (the link parameters can be forged; Update 1 review M5). Webhooks `orders/create`, `orders/paid`, `orders/cancelled`, `refunds/create` with `include_fields` keep the payload to the fields above.
Why not `read_all_orders`: webhooks arrive in real time and the reconcile job looks back 48 hours; nothing needs orders older than 60 days.

## write_discounts (optional, requested only when a merchant turns on Publish offers)

Short text:
> Only merchants who publish their own offers are asked for this. Shoperks creates the single-use coupon codes for the offer the merchant publishes, one code per buyer, and removes unused codes when they expire. This means the merchant never types codes, each buyer's code works once, and the merchant can see exactly which orders came from Shoperks. Shoperks only creates, updates and deletes its own discounts, titled "Shoperks: ...", and never changes the merchant's other discounts.

Where the merchant sees it: the Publish offers switch asks for it through Shopify's own permission prompt; the offer page shows "Codes for this week: N left".
Why optional: merchants who only show offers on their Thank You page never need it.

## Shop data read without a scope
Shop name, domain, primary domain, currency and time zone (`shop { ... }`). App-owned metafield `$app:shoperks/config` written by the app (no scope, verified in WP16 / U1 H2).
