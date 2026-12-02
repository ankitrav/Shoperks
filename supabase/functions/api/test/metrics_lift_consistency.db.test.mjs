// WP24 integration (wave 3): advertiser metrics (WP11, migration 020 rollup + /metrics?role=advertiser) and the
// coupon lift report (WP21, migration 021 fn_advertiser_lift -> 016 fn_lift_counts -> admin/lift.ts) read the
// SAME facts and must agree on one shared fixture.
//
// Shared definitions (both sides):
//   serve      one t_offer_serve row per (order, offer); the lift splits it by arm, metrics does not
//   claim      one t_coupon_allocation row for a served (order, offer); never on a link-arm serve
//   redemption a CONFIRMED advertiser order; reversed (refund, cancel) and pending never count
//              (metrics: t_redemption confirmed by code, t_attributed_order confirmed by token and/or code;
//               lift: t_attributed_order confirmed, "orders" = token or token_and_code, "ordersAny" = any match)
//
// Two differences are on purpose and pinned here so nobody "fixes" one side:
//   1. Dates: metrics put each fact on its own UTC day (claim day, order day); the lift is a serve cohort (every
//      claim and order of the serves made in the range, whenever it happened). Over a range that contains all
//      facts the numbers are equal; at the edge of a range they can differ.
//   2. Repeat orders: the lift counts serves that led to an order (a proportion needs 0 or 1 per serve; revenue
//      still sums every order); metrics count every attributed order.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { getMetrics } from '../lib/metrics.ts';
import { liftRoute } from '../../admin/lift.ts';
import * as h from './helpers.mjs';

let pool, rpc, ADV, H1, H2, A, dA;
const NOV = { from: '2026-11-01', to: '2026-11-30' };
const allocs = {};
let orderSeq = 5000;

const serve = (pid, arm, at, host = H1) => pool.query(
  `insert into t_offer_serve (order_public_id, deal_id, host_shop_id, position, served_at, ref_token, arm)
   values ($1, $2, $3, 1, $4, substr(md5($1), 1, 16), $5)`, [pid, dA, host, at, arm]);
async function claim(pid, at, host = H1) {
  const r = await pool.query(
    `insert into t_coupon_allocation (deal_id, order_public_id, host_shop_id, contact_hash, consent_given, allocated_at,
                                      verified_at, code, expires_at)
     values ($1::bigint, $2::text, $3, md5($2::text), true, $4, $4, 'U-' || $2::text, '2027-01-31T00:00:00Z') returning id`,
    [dA, pid, host, at]);
  allocs[pid] = Number(r.rows[0].id);
}
// One advertiser order the way fn_order_apply records it: a code match writes t_redemption AND t_attributed_order
// (matched_by code or token_and_code); a token-only match writes t_attributed_order only.
async function order(pid, { matched, total, status = 'confirmed', at }) {
  const oid = ++orderSeq;
  const s = (await pool.query('select arm, served_at, host_shop_id from t_offer_serve where order_public_id = $1 and deal_id = $2', [pid, dA])).rows[0];
  if (matched !== 'token') {
    const code = (await pool.query(
      `insert into t_issued_code (deal_id, advertiser_shop_id, code, status, allocation_id)
       values ($1, $2, $3, 'redeemed', $4) returning id`, [dA, ADV, `U-${pid}-${oid}`, allocs[pid]])).rows[0].id;
    await pool.query(
      `insert into t_redemption (issued_code_id, allocation_id, deal_id, advertiser_shop_id, host_shop_id, order_id, order_total,
                                 currency, status, order_created_at, confirmed_at, reversed_at)
       values ($1, $2, $3, $4, $5, $6, $7, 'INR', $8::text, $9::timestamptz,
               case when $8::text = 'confirmed' then $9::timestamptz end, case when $8::text = 'reversed' then $9::timestamptz end)`,
      [code, allocs[pid], dA, ADV, s.host_shop_id, oid, total, status === 'pending' ? 'pending' : status, at]);
  }
  await pool.query(
    `insert into t_attributed_order (advertiser_shop_id, order_id, serve_pid, deal_id, arm, matched_by, order_total, currency,
                                     status, order_created_at, served_at)
     values ($1, $2, $3, $4, $5, $6, $7, 'INR', $8, $9, $10)`,
    [ADV, oid, pid, dA, s.arm, matched, total, status, at, s.served_at]);
  return oid;
}
async function reverse(oid) { // what fn_refund_apply / a cancellation does to both rows of one order
  await pool.query(`update t_redemption set status = 'reversed', reversed_at = now() where advertiser_shop_id = $1 and order_id = $2`, [ADV, oid]);
  await pool.query(`update t_attributed_order set status = 'reversed', reverse_reason = 'refunded_full', reversed_at = now(), updated_at = now()
                     where advertiser_shop_id = $1 and order_id = $2`, [ADV, oid]);
}

const refresh = () => rpc('fn_refresh_daily_metrics', { p_from: '2026-10-25', p_to: '2026-12-02' });
async function metrics(range = NOV) {
  const r = await getMetrics(rpc, ADV, new URLSearchParams({ role: 'advertiser', groupBy: 'deal', ...range }), '2026-12-02');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const row = r.body.rows.find((x) => x.key === String(dA));
  return { totals: r.body.totals, row };
}
async function lift(range = NOV) {
  const res = await liftRoute({ url: new URL(`https://x/api/admin/advertiser/offers/${dA}/lift?from=${range.from}&to=${range.to}`),
    shopId: ADV, deps: { db: { rpc } } }, { id: String(dA) });
  assert.equal(res.status, 200);
  return res.json();
}
const sum = (l, k) => l.arms.coupon[k] + l.arms.link[k];
const confirmedRedemptions = async () => Number((await pool.query(
  `select count(*) n from t_redemption where deal_id = $1 and status = 'confirmed'`, [dA])).rows[0].n);

before(async () => {
  ({ pool, rpc } = await h.setupDb());
  await h.reset(pool);
  H1 = await h.shop(pool, 'h1-consistency-host.myshopify.com', { categories: ['pets'] });
  H2 = await h.shop(pool, 'h2-consistency-host.myshopify.com', { categories: ['books_stationery'] });
  ADV = await h.shop(pool, 'adv-consistency.myshopify.com', { categories: ['fashion_apparel'] });
  await pool.query('update t_shop_install set is_advertiser = true, advertiser_enabled_at = now() where id = $1', [ADV]);
  A = await h.brand(pool, 'Consistent', { categories: ['fashion_apparel'], shopId: ADV });
  dA = await h.deal(pool, A, { title: 'Consistent 10%', codeMode: 'unique' });
  await pool.query('update t_partner_deal set lift_test = true where id = $1', [dA]);
  await h.flag(pool, 'lift_test', true);

  // 12 coupon-arm serves and 4 link-arm serves on two hosts, all in November (UTC).
  for (let i = 1; i <= 12; i++) await serve(`c${i}`, 'coupon', `2026-11-${String(i + 1).padStart(2, '0')}T10:00:00Z`, i % 2 ? H1 : H2);
  for (let i = 1; i <= 4; i++) await serve(`l${i}`, 'link', `2026-11-${String(i + 1).padStart(2, '0')}T11:00:00Z`);
  // Claims: 8 of the coupon serves, the same day. Link serves cannot claim (409 not_available).
  for (let i = 1; i <= 8; i++) await claim(`c${i}`, `2026-11-${String(i + 1).padStart(2, '0')}T10:05:00Z`, i % 2 ? H1 : H2);

  // Advertiser orders (all in November):
  await order('c1', { matched: 'token_and_code', total: 1000, at: '2026-11-05T10:00:00Z' }); // redemption + token
  await order('c2', { matched: 'token_and_code', total: 800, at: '2026-11-06T10:00:00Z' });
  await order('c3', { matched: 'code', total: 500, at: '2026-11-07T10:00:00Z' });             // code only (link lost)
  await order('c4', { matched: 'token_and_code', total: 600, status: 'reversed', at: '2026-11-08T10:00:00Z' }); // refunded
  await order('c5', { matched: 'token_and_code', total: 900, status: 'pending', at: '2026-11-09T10:00:00Z' });  // not paid yet
  await order('c9', { matched: 'token', total: 300, at: '2026-11-12T10:00:00Z' });             // visited by token, no code
  await order('l1', { matched: 'token', total: 700, at: '2026-11-06T12:00:00Z' });             // link arm order
  await order('l2', { matched: 'token', total: 400, status: 'reversed', at: '2026-11-07T12:00:00Z' });
  await refresh();
});
after(async () => { await pool.end(); });

describe('advertiser metrics (WP11) and lift report (WP21): one fixture, same numbers', () => {
  test('exact numbers on both sides', async () => {
    const { totals, row } = await metrics();
    const l = await lift();
    assert.deepEqual([totals.serves, totals.claims, totals.redemptions, totals.reversals, totals.attributedOrders, totals.redeemedGmv],
      [16, 8, 3, 1, 5, 2300]);
    assert.deepEqual([row.serves, row.claims, row.attributedOrders], [16, 8, 5]);
    assert.deepEqual(pickArm(l.arms.coupon), { serves: 12, claims: 8, orders: 3, ordersAny: 4 });
    assert.deepEqual(pickArm(l.arms.link), { serves: 4, claims: 0, orders: 1, ordersAny: 1 });
  });

  test('serves: metrics = coupon arm + link arm', async () => {
    const { totals, row } = await metrics();
    const l = await lift();
    assert.equal(totals.serves, sum(l, 'serves'));
    assert.equal(row.serves, sum(l, 'serves'));
  });

  test('claims: metrics = lift claims, all on the coupon arm', async () => {
    const { totals } = await metrics();
    const l = await lift();
    assert.equal(totals.claims, sum(l, 'claims'));
    assert.equal(l.arms.link.claims, 0);
  });

  test('confirmed orders: metrics attributedOrders = lift ordersAny; code redemptions are the code-matched ones', async () => {
    const { totals } = await metrics();
    const l = await lift();
    assert.equal(totals.attributedOrders, sum(l, 'ordersAny'), 'pending and reversed excluded on both sides');
    // Every confirmed code redemption (t_redemption) is one confirmed code-matched attributed order.
    const codeMatched = Number((await pool.query(
      `select count(*) n from t_attributed_order where deal_id = $1 and status = 'confirmed' and matched_by in ('code','token_and_code')`,
      [dA])).rows[0].n);
    assert.equal(totals.redemptions, codeMatched);
    assert.equal(totals.redemptions, await confirmedRedemptions());
    // ordersAny - orders = code-only orders (they are redemptions, but the lift does not use them for the result).
    assert.equal(l.arms.coupon.ordersAny - l.arms.coupon.orders, 1);
  });

  test('a refund after the fact moves both sides by the same amount', async () => {
    const before = { m: (await metrics()).totals, l: await lift() };
    const oid = Number((await pool.query(`select order_id from t_attributed_order where serve_pid = 'c2'`)).rows[0].order_id);
    await reverse(oid);
    await refresh();
    const m = (await metrics()).totals;
    const l = await lift();
    assert.equal(before.m.redemptions - m.redemptions, 1);
    assert.equal(m.reversals - before.m.reversals, 1);
    assert.equal(before.m.attributedOrders - m.attributedOrders, 1);
    assert.equal(sum(before.l, 'ordersAny') - sum(l, 'ordersAny'), 1);
    assert.equal(before.l.arms.coupon.orders - l.arms.coupon.orders, 1);
    assert.equal(m.attributedOrders, sum(l, 'ordersAny'));
    assert.equal(m.redemptions, await confirmedRedemptions());
  });

  test('on purpose: a range edge splits by fact day (metrics) vs serve cohort (lift)', async () => {
    // Served 30 Nov 23:50 UTC, claimed 1 Dec 00:10 UTC.
    await serve('edge', 'coupon', '2026-11-30T23:50:00Z');
    await claim('edge', '2026-12-01T00:10:00Z');
    await refresh();
    const m = (await metrics()).totals;
    const l = await lift();
    assert.equal(m.serves, sum(l, 'serves'), 'the serve is in November on both sides');
    assert.equal(sum(l, 'claims') - m.claims, 1, 'November metrics count the claim on 1 Dec; the November cohort includes it');
    const wide = { from: '2026-11-01', to: '2026-12-02' };
    assert.equal((await metrics(wide)).totals.claims, sum(await lift(wide), 'claims'), 'equal once the range holds every fact');
  });

  test('on purpose: a second order on the same serve is one converting serve for the lift, two orders in metrics', async () => {
    const before = { m: (await metrics()).totals, l: await lift() };
    await order('c9', { matched: 'token', total: 250, at: '2026-11-20T10:00:00Z' });
    await refresh();
    const m = (await metrics()).totals;
    const l = await lift();
    assert.equal(m.attributedOrders - before.m.attributedOrders, 1);
    assert.equal(sum(l, 'ordersAny'), sum(before.l, 'ordersAny'));
    assert.equal(l.arms.coupon.orders, before.l.arms.coupon.orders);
    // Revenue per serve still includes the repeat order (sum of every token-matched confirmed order / serves).
    assert.ok(l.arms.coupon.revenuePerServe > before.l.arms.coupon.revenuePerServe);
  });
});

function pickArm(a) {
  return { serves: a.serves, claims: a.claims, orders: a.orders, ordersAny: a.ordersAny };
}
