# Edge cases a reviewer may hit (U2, staging), 2026-12-15

Run by Claude in the founder's Chrome after staging runs the submission build (STAGING_REDEPLOY_2026-12-15.md).
The founder does any checkout (Bogus Gateway card `1`). Results go to `docs/v2/SPIKES.md`.

Stores: Store A `shoperks-staging` (host), Store B `shoperks-staging-brand` (brand), Store C
`shoperks-fresh-install` (new on 2026-12-15, never had Shoperks), app "Shoperks Dev" only.

| # | Case | What passes |
| --- | --- | --- |
| E1 | First install on Store C | Install screen lists only the scopes in the toml; admin opens with no error card on the first try; onboarding asks for a category and terms before anything goes live |
| E2 | Banner before setup | Thank You page on Store C shows nothing from Shoperks until the block is added and setup is done; no console errors |
| E3 | Add the block, finish setup | Banner shows on Store C's Thank You page; link opens rewards.html with the order |
| E4 | Uninstall and reinstall Store C | `app/uninstalled` marks the install; reinstall opens onboarding again or resumes cleanly, never a blank screen; old session not reused |
| E5 | Privacy webhooks | Unsigned or wrongly signed POST to `gdpr` gets 401; Shopify's own test sends (customers/data_request, customers/redact, shop/redact) get 200 |
| E6 | Publish offers without write_discounts | Clear prompt to grant the permission; declining leaves the brand unpublished with a message, no crash |
| E7 | Rewards page edge cases | Opened twice for one order; after claiming (shows the same code, no second code); no offers in the category (friendly empty state); missing or bad params (friendly error) |
| E8 | Used or expired code | A used single-use code is refused at Store B checkout; the page never hands out a used code again |
| E9 | Mobile view | rewards.html and the privacy page at 390 px wide: no sideways scroll, buttons reachable |
| E10 | Links | Privacy, host terms, advertiser terms, support email: all open, all say the same thing as the listing |

## E5 commands (founder, Mac, staging only)

From `~/shoperks/shopify-app` (Node 22):
```
curl -s -o /dev/null -w "%{http_code}\n" -X POST https://xkzvpkompvtdgudtxmls.supabase.co/functions/v1/gdpr -H 'Content-Type: application/json' -H 'X-Shopify-Topic: customers/redact' -H 'X-Shopify-Shop-Domain: shoperks-fresh-install.myshopify.com' -H 'X-Shopify-Hmac-Sha256: ZmFrZQ==' -d '{}'
```
Must print `401` (wrong signature refused).
```
../scripts/guard-prod.sh npx shopify app webhook trigger --config shoperks-dev --topic customers/data_request --api-version 2026-10 --delivery-method http --address https://xkzvpkompvtdgudtxmls.supabase.co/functions/v1/gdpr
```
Then the same with `--topic customers/redact` and `--topic shop/redact`. Each must report success (Shopify signs them
with the Dev app's secret). Claude then checks `t_webhook_receipt` / `t_gdpr_request` on staging.
