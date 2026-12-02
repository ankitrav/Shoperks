// WP6 acceptance (backend): a fixture with known events produces exact numbers per SCOPE 8, and
// host and advertiser views over the same rows agree on claims and redemptions.
// Session time zone is Asia/Kolkata (see helpers) to prove buckets are UTC days.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { getMetrics } from '../lib/metrics.ts';
import * as h from './helpers.mjs';

let pool, rpc, H1, H2, ADV, A, C, dA, dC;
const allocs = {};

before(async () => {
  ({ pool, rpc } = await h.setupDb());
  await h.reset(pool);
  H1 = await h.shop(pool, 'h1.myshopify.com', { categories: ['pets'] });
  H2 = await h.shop(pool, 'h2.myshopify.com', { categories: ['books_stationery'] });
  ADV = await h.shop(pool, 'alpha.myshopify.com', { categories: ['fashion_apparel'] });
  // WP11: the advertiser view needs Publish offers on (fn_metrics_advertiser_on).
  await pool.query('update t_shop_install set is_advertiser = true, advertiser_enabled_at = now() where id = $1', [ADV]);
  A = await h.brand(pool, 'Alpha', { categories: ['fashion_apparel'], shopId: ADV });
  C = await h.brand(pool, 'Gamma', { categories: ['gifts'] });
  dA = await h.deal(pool, A, { title: 'Alpha 10%' });
  dC = await h.deal(pool, C, { title: 'Gamma gift' });

  const ev = (type, pid, host, at) => pool.query(
    'insert into t_event_log (event_type, order_public_id, host_shop_id, created_at) values ($1, $2, $3, $4)', [type, pid, host, at]);
  const serve = (pid, deal, host, at, pos = 1) => pool.query(
    'insert into t_offer_serve (order_public_id, deal_id, host_shop_id, position, served_at) values ($1, $2, $3, $4, $5)', [pid, deal, host, pos, at]);
  const claim = async (pid, deal, host, at, verified) => {
    const r = await pool.query(
      `insert into t_coupon_allocation (deal_id, order_public_id, host_shop_id, contact_hash, consent_given, allocated_at, verified_at, code)
       values ($1, $2, $3, md5($2), true, $4, $5, 'SHARED') returning id`, [deal, pid, host, at, verified ? at : null]);
    allocs[pid] = Number(r.rows[0].id);
  };

  // Day 1 (2026-11-01 UTC). o1 click at 23:30Z is 05:00 IST on 11-02 but must count on 11-01.
  for (const o of ['o1', 'o2', 'o3']) await ev('impression', o, H1, '2026-11-01T10:00:00Z');
  await ev('portal_view', 'o1', H1, '2026-11-01T23:30:00Z');
  await ev('portal_view', 'o1', H1, '2026-11-01T23:40:00Z'); // reload: same order, ignored
  await ev('portal_view', 'o2', H1, '2026-11-01T11:00:00Z');
  await ev('click', 'o2', H1, '2026-11-01T11:00:00Z'); // duplicate click event: ignored by definition
  await ev('portal_view', 'o1', H1, '2026-11-02T09:00:00Z'); // reopened next day: not a new click
  await serve('o1', dA, H1, '2026-11-01T23:31:00Z', 1);
  await serve('o1', dC, H1, '2026-11-01T23:31:00Z', 2);
  await serve('o2', dA, H1, '2026-11-01T11:01:00Z', 1);
  await claim('o1', dA, H1, '2026-11-01T23:35:00Z', true);
  await claim('o2', dA, H1, '2026-11-01T11:05:00Z', false);
  // Day 2, host 2
  await ev('impression', 'o4', H2, '2026-11-02T08:00:00Z');
  await ev('portal_view', 'o4', H2, '2026-11-02T08:01:00Z');
  await serve('o4', dA, H2, '2026-11-02T08:02:00Z');
  await claim('o4', dA, H2, '2026-11-02T08:03:00Z', true);
  // Day 3: redemptions on the advertiser store (o1 confirmed 1000, o4 reversed 500)
  const code = async (pid, c) => (await pool.query(
    `insert into t_issued_code (deal_id, advertiser_shop_id, code, status, allocation_id) values ($1, $2, $3, 'redeemed', $4) returning id`,
    [dA, ADV, c, allocs[pid]])).rows[0].id;
  const red = (codeId, pid, host, orderId, total, status) => pool.query(
    `insert into t_redemption (issued_code_id, allocation_id, deal_id, advertiser_shop_id, host_shop_id, order_id, order_total,
                               currency, status, order_created_at, confirmed_at, reversed_at)
     values ($1, $2, $3, $4, $5, $6, $7, 'INR', $8, '2026-11-03T12:00:00Z', now(), $9)`,
    [codeId, allocs[pid], dA, ADV, host, orderId, total, status, status === 'reversed' ? new Date() : null]);
  await red(await code('o1', 'ALPHA-SP0000000A'), 'o1', H1, 9001, 1000, 'confirmed');
  await red(await code('o4', 'ALPHA-SP0000000B'), 'o4', H2, 9002, 500, 'reversed');

  await rpc('fn_refresh_daily_metrics', { p_from: '2026-11-01', p_to: '2026-11-03' });
});
after(async () => { await pool.end(); });

const range = { from: '2026-11-01', to: '2026-11-03' };
const get = async (shopId, o) => {
  const r = await getMetrics(rpc, shopId, new URLSearchParams({ ...range, ...o }), '2026-11-28');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};

test('host H1 totals match the fixture exactly', async () => {
  const m = await get(H1, { role: 'host' });
  assert.deepEqual(
    { ...m.totals },
    { impressions: 3, clicks: 2, serves: 3, claims: 2, verifiedClaims: 1, redemptions: 1, reversals: 0, redeemedGmv: 1000,
      hostEarnings: 0, advertiserSpend: null, clickRate: 0.6667, claimRate: 1, redemptionRate: 0.5,
      // Update 2 (WP11): shared counters 0 in this U1 fixture, advertiser-only fields null for a host
      shopClicks: 0, autoApplyShare: null, attributedOrders: 0, remindersSent: null, redeemedAfterReminder: null,
      redeemedAfterReminderRate: null, expiredClaims: null, expiredUnused: null, expiredUnusedRate: null, daysToRedeem: null });
  assert.deepEqual(m.rows.map((r) => [r.key, r.impressions, r.clicks, r.claims, r.redemptions]), [
    ['2026-11-01', 3, 2, 2, 0], ['2026-11-02', 0, 0, 0, 0], ['2026-11-03', 0, 0, 0, 1]]);
  assert.equal(m.tz, 'UTC');
});

test('host H2 totals', async () => {
  const t = (await get(H2, { role: 'host' })).totals;
  assert.deepEqual([t.impressions, t.clicks, t.serves, t.claims, t.verifiedClaims, t.redemptions, t.reversals, t.redeemedGmv],
    [1, 1, 1, 1, 1, 0, 1, 0]);
});

test('host by brand: per-brand rows of brands shown on that store', async () => {
  const m = await get(H1, { role: 'host', groupBy: 'brand' });
  assert.deepEqual(m.rows.map((r) => [r.key, r.label, r.serves, r.claims, r.claimRate]),
    [[String(A), 'Alpha', 2, 2, 1], [String(C), 'Gamma', 1, 0, 0]]);
});

test('advertiser view agrees with the sum of host views on claims and redemptions', async () => {
  const adv = (await get(ADV, { role: 'advertiser' })).totals;
  assert.deepEqual([adv.serves, adv.claims, adv.verifiedClaims, adv.redemptions, adv.reversals, adv.redeemedGmv],
    [3, 3, 2, 1, 1, 1000]);
  assert.equal(adv.impressions, null);
  assert.equal(adv.claimRate, 1);
  let claims = 0, redemptions = 0;
  for (const host of [H1, H2]) {
    const rows = (await get(host, { role: 'host', groupBy: 'brand' })).rows.filter((r) => r.key === String(A));
    claims += rows.reduce((s, r) => s + r.claims, 0);
    redemptions += rows.reduce((s, r) => s + r.redemptions, 0);
  }
  assert.equal(claims, adv.claims);
  assert.equal(redemptions, adv.redemptions);
});

test('advertiser by deal never exposes host ids or domains', async () => {
  const m = await get(ADV, { role: 'advertiser', groupBy: 'deal' });
  assert.deepEqual(m.rows.map((r) => [r.key, r.label, r.claims]), [[String(dA), 'Alpha 10%', 3]]);
  const s = JSON.stringify(m);
  assert.doesNotMatch(s, /myshopify|hostShop|host_shop/i);
  assert.equal(m.totals.hostEarnings, null);
});

test('advertiser view: 403 until Publish offers is on; on but without a brand: empty', async () => {
  const r = await getMetrics(rpc, H1, new URLSearchParams({ ...range, role: 'advertiser' }));
  assert.deepEqual([r.status, r.body.error], [403, 'advertiser_not_enabled']);
  await pool.query('update t_shop_install set is_advertiser = true, advertiser_enabled_at = now() where id = $1', [H2]);
  const m = await get(H2, { role: 'advertiser' });
  assert.equal(m.totals.claims, 0);
  await pool.query('update t_shop_install set is_advertiser = false, advertiser_enabled_at = null where id = $1', [H2]);
});

test('bad query is 400', async () => {
  const r = await getMetrics(rpc, H1, new URLSearchParams({ role: 'host', groupBy: 'host' }));
  assert.equal(r.status, 400);
});

test('rollup is idempotent and the tick picks up late facts on old days', async () => {
  await rpc('fn_refresh_daily_metrics', { p_from: '2026-11-01', p_to: '2026-11-03' });
  assert.equal((await get(H1, { role: 'host' })).totals.claims, 2);
  // o2 claim gets verified late; o1 redemption is reversed weeks after its order date
  await pool.query('update t_coupon_allocation set verified_at = now() where id = $1', [allocs.o2]);
  await pool.query(`update t_redemption set status = 'reversed', reverse_reason = 'cancelled', reversed_at = now() where order_id = 9001`);
  const n = await rpc('fn_metrics_rollup_tick', {});
  assert.ok(n >= 3); // today, yesterday, 2026-11-01 (verification), 2026-11-03 (reversal)
  const t = (await get(H1, { role: 'host' })).totals;
  assert.equal(t.verifiedClaims, 2);
  assert.equal(t.redemptions, 0);
  assert.equal(t.reversals, 1);
});
