// Migration 023 (staging 2026-12-15): a code that finishes importing after its cohort closed is voided by the next
// tick, so the code_pool job deletes it on Shopify instead of leaving a valid unused code on the brand's discount.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { newPool, q, resetDb } from "../lib/pg.ts";
import { brand, shop, uniqueDeal } from "../lib/wp9_fixtures.ts";

let pool: pg.Pool;
let dealId: number;
let adv: number;

before(async () => {
  await resetDb();
  pool = newPool(4);
  adv = await shop(pool, "late-adv.myshopify.com");
  dealId = await uniqueDeal(pool, await brand(pool, adv, "Late", "late-adv.myshopify.com"), { validityDays: 21 });
});
after(async () => { await pool?.end(); });

test("closed cohort: a code that became available after the close is voided by the next tick; assigned codes are kept", async () => {
  const [{ id: cid }] = await q<{ id: number }>(pool, `
    insert into t_discount_cohort (deal_id, cohort_no, serve_from, serve_until, code_expires_at, status, shopify_discount_gid, closed_at)
    values ($1, 1, now() - interval '7 days', now() - interval '1 minute', now() + interval '20 days', 'closed',
            'gid://shopify/DiscountCodeNode/9', now()) returning id`, [dealId]);
  await pool.query(`insert into t_issued_code (deal_id, advertiser_shop_id, code, status, cohort_id)
                    values ($1, $2, 'SPLATE00001', 'available', $3), ($1, $2, 'SPLATE00002', 'assigned', $3)`, [dealId, adv, cid]);
  const [t] = await q<{ closed: number; voided: number }>(pool, "select * from fn_cohort_tick()");
  assert.equal(Number(t.voided), 1);
  const rows = await q<{ code: string; status: string }>(pool, "select code, status from t_issued_code where cohort_id = $1 order by code", [cid]);
  assert.deepEqual(rows.map((r) => [r.code, r.status]), [["SPLATE00001", "void"], ["SPLATE00002", "assigned"]]);
  const [again] = await q<{ voided: number }>(pool, "select * from fn_cohort_tick()");
  assert.equal(Number(again.voided), 0, "second tick is a no-op");
});
