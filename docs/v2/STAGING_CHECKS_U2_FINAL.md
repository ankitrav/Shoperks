# Last staging checks before production (U2), for the founder

Written 2026-12-12. About 60 to 90 minutes. Everything here is on **staging only**: Supabase `xkzvpkompvtdgudtxmls`,
app "Shoperks Dev", stores `shoperks-staging` (A, shows offers) and `shoperks-staging-brand` (B, publishes offers).
Never use the live app, the live Supabase project, `shoperks-dtpxf0et` or www.shoperks.in here.

SQL below runs in the Supabase dashboard of the **staging** project: SQL Editor, paste, Run. Check the project name at
the top of the page says `shoperks-staging` before every Run.

Write each result (PASS or FAIL, plus the value you saw) in the table at the end and send it back, or paste it into
`docs/v2/SPIKES.md`.

## 0. Before you start (5 minutes)

1. Store B has one approved live offer with codes (from 2026-12-03). Check:
   ```sql
   select c.id as cohort, c.deal_id, c.status, c.serve_until, c.shopify_discount_gid,
          (select count(*) from t_issued_code i where i.cohort_id = c.id and i.status = 'available') as available
     from t_discount_cohort c order by c.id desc limit 3;
   ```
   Expect one row with status `live` and `available` above 0. Note the `deal_id` and `cohort` numbers.
2. The terms texts were finalised on 2026-12-15. Update their fingerprints on staging:
   ```sql
   update t_legal_doc set text_sha256 = 'a9fd0c3b6202225ceb13ddabb0433db27b4d18c6ff1fb843cb1d3455e628f8a4'
    where doc = 'advertiser_terms' and version = '2026-12-01';
   update t_legal_doc set text_sha256 = '5ef2578247c80ed17b299355015457f0a63017b96720ff6a2d47a16706a24337'
    where doc = 'host_terms' and version = '2026-12-01';
   ```
3. Test card on both stores: card number `1`, any future expiry, any CVV.

## 1. Cancel and refund reversals (20 minutes)

Each part needs one code. Get a code: place an order on store A, open "View my rewards", claim the store B offer with
your own email, copy the code. Then use it on store B (paste it at checkout, pay with card 1).

After each store B order, wait 30 seconds and run:
```sql
select id, order_id, status, reverse_reason, order_total, refunded_amount, confirmed_at, reversed_at
  from t_redemption order by id desc limit 3;
```

| Part | Do on store B admin (Orders) | Expect in the newest row |
| --- | --- | --- |
| 1a Cancel | Open the order, More actions, Cancel order, Cancel | `status = reversed`, `reverse_reason = cancelled` |
| 1b Full refund | New code and order. Refund, refund all items, Refund | `reversed`, `refunded_full` |
| 1c Partial refund | New code and order with 2 items. Refund only 1 item | `status = confirmed` (not reversed), `refunded_amount` above 0 |

Also on store A: cancel one store A order **before** claiming its reward, then try to claim on it. Expect the rewards
page to say the reward is not available (no code).

## 2. Code expiry date and deleting unused codes (15 minutes)

Shopify part (U2-6): open store B admin, Discounts, the discount named "Shoperks: ...". Check it has an end date and
that the codes listed under it are the Shoperks ones. Note the number of codes.

Now end the current week's codes early, so the job deletes the unused ones and opens a new week:
```sql
update t_discount_cohort set serve_until = now() - interval '1 minute' where id = <cohort from step 0>;
```
Run the code job now instead of waiting 10 minutes:
```sql
select command from cron.job where jobname = 'shoperks_code_pool_refill';
```
Copy the text it shows into a new SQL query and Run it. Wait 1 minute, run it once more, then:
```sql
select c.id, c.status, c.serve_until,
       count(*) filter (where i.status = 'void') as void,
       count(*) filter (where i.status = 'void' and i.shopify_deleted_at is not null) as deleted_on_shopify,
       count(*) filter (where i.status = 'available') as available
  from t_discount_cohort c left join t_issued_code i on i.cohort_id = c.id
 group by c.id order by c.id desc limit 3;
```
Expect: the old cohort `closed`, its `void` count equal to `deleted_on_shopify`; a new cohort `live` with codes
`available`. In store B admin, Discounts: the old discount shows only codes that were claimed; a new "Shoperks: ..."
discount exists. Codes buyers already claimed still work (use one from part 1 if you kept an unused one).

## 3. Order lookup when the order notice is late (U2-7, 10 minutes)

This checks that a buyer still gets a code at once if Shopify's order notice has not arrived yet.
1. Place an order on store A. Do not open the rewards page yet.
2. Wait 30 seconds, then hide the order notice we received:
   ```sql
   delete from t_host_order h using t_shop_install s
    where s.id = h.shop_id and s.shop_domain = 'shoperks-staging.myshopify.com'
      and h.order_id = (select h2.order_id from t_host_order h2 where h2.shop_id = s.id
                         order by h2.order_created_at desc limit 1)
   returning h.order_id;
   ```
3. Now open "View my rewards" and claim the store B offer.

The delete shows the order number it removed. Expect: the code appears on the first try, or after one "Confirming your order" message that clears within a few
seconds. Then this shows the order again (added by the lookup):
```sql
select h.order_id, h.updated_at from t_host_order h join t_shop_install s on s.id = h.shop_id
 where s.shop_domain = 'shoperks-staging.myshopify.com' order by h.updated_at desc limit 1;
```
And in Supabase, Edge Functions, `api`, Logs: no line with `host_order_mismatch`.

## 4. IP allowlist with token exchange (Dev app, 10 minutes)

The IP allowlist is on for "Shoperks Dev". This checks our servers can still call Shopify.
1. Open store A admin, Apps, Shoperks Dev. The Home page loads with numbers (this uses token exchange). Then
   Settings, switch offers off and on again: both save.
2. Open store B admin, Apps, Shoperks Dev, My offers: the offer and its "Codes for this week" show.
3. Part 2 above already called Shopify from the jobs server, and part 3 from the api server.
4. Supabase, Edge Functions, Logs for `admin`, `api` and `jobs` from the last hour: search for `403` and
   `IP`. Expect nothing about IP addresses or "not allowed".

If anything fails with 403 here, stop and send the log line: the production allowlist has the same settings.

## 5. Clean up (5 minutes)

- Store A: leave offers on (staging only).
- Remove test orders if you like; nothing else to reset (no flags were changed).

## Results

| Check | Result | Value seen |
| --- | --- | --- |
| 1a Cancel reverses | | |
| 1b Full refund reverses | | |
| 1c Partial refund does not reverse | | |
| 1d Cancelled host order gives no code | | |
| 2 Discount end date on Shopify | | |
| 2 Unused codes deleted on Shopify, new week opened | | |
| 3 Late notice: code at once, order row back, no mismatch log | | |
| 4 Admin loads and saves, jobs and api reach Shopify, no 403 | | |
