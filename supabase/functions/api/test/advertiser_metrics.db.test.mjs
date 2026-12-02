// WP11 acceptance (SCOPE WP11, SCOPE_U2 3.6, 11): a fixture with known facts gives exact numbers for every
// Update 2 metric; host and advertiser views agree on shared metrics; no host identifier reaches an advertiser;
// the rollup is exactly-once and re-rolls the days that late facts (confirmations, reversals) touch.
// Migration 020 (fn_refresh_daily_metrics, fn_metrics_rollup_tick, fn_metrics_rows_v2, fn_redeem_days).
// Session time zone is Asia/Kolkata (helpers) to prove UTC day buckets.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { getMetrics } from '../lib/metrics.ts';
import * as h from './helpers.mjs';

let pool, rpc, ADV, ADV2, A, C, dA, dA2, dC;
const H = {};
const allocs = {};
const range = { from: '2026-11-01', to: '2026-11-30' };

const ev = (type, pid, deal, at, mode) => pool.query(
  `insert into t_event_log (event_type, order_public_id, deal_id, host_shop_id, metadata, created_at)
   values ($1, $2, $3, null, $4, $5)`, [type, pid, deal, JSON.stringify(mode ? { mode } : {}), at]);
const serve = (pid, deal, host, at, token) => pool.query(
  `insert into t_offer_serve (order_public_id, deal_id, host_shop_id, position, served_at, ref_token)
   values ($1, $2, $3, 1, $4, $5)`, [pid, deal, host, at, token ?? null]);
async function claim(pid, deal, host, at, expires, verified = false) {
  const r = await pool.query(
    `insert into t_coupon_allocation (deal_id, order_public_id, host_shop_id, contact_hash, consent_given, allocated_at,
                                      verified_at, code, expires_at)
     values ($1::bigint, $2::text, $3, md5($2::text || $1::text), true, $4, $5, 'C-' || $2::text || '-' || $1::text, $6) returning id`,
    [deal, pid, host, at, verified ? at : null, expires]);
  allocs[`${pid}:${deal}`] = Number(r.rows[0].id);
  return allocs[`${pid}:${deal}`];
}
async function redeem(pid, deal, host, orderId, total, status, orderAt) {
  const alloc = allocs[`${pid}:${deal}`];
  const code = (await pool.query(
    `insert into t_issued_code (deal_id, advertiser_shop_id, code, status, allocation_id)
     values ($1, $2, $3, 'redeemed', $4) returning id`, [deal, ADV, `ALPHA-${orderId}`, alloc])).rows[0].id;
  await pool.query(
    `insert into t_redemption (issued_code_id, allocation_id, deal_id, advertiser_shop_id, host_shop_id, order_id, order_total,
                               currency, status, order_created_at, confirmed_at, reversed_at)
     values ($1, $2, $3, $4, $5, $6, $7, 'INR', $8::text, $9::timestamptz, case when $8::text = 'confirmed' then $9::timestamptz end,
             case when $8::text = 'reversed' then $9::timestamptz end)`,
    [code, alloc, deal, ADV, host, orderId, total, status, orderAt]);
}
const attributed = (orderId, pid, deal, matchedBy, total, status, orderAt, servedAt, arm = 'coupon') => pool.query(
  `insert into t_attributed_order (advertiser_shop_id, order_id, serve_pid, deal_id, arm, matched_by, order_total, currency,
                                   status, order_created_at, served_at)
   values ($1, $2, $3, $4, $5, $6, $7, 'INR', $8, $9, $10)`,
  [ADV, orderId, pid, deal, arm, matchedBy, total, status, orderAt, servedAt]);
const outbox = (pid, deal, status, sentAt, skip = null) => pool.query(
  `insert into t_email_outbox (allocation_id, kind, due_at, status, sent_at, skip_reason)
   values ($1, 'expiry_reminder', coalesce($3::timestamptz, '2026-11-10T00:00:00Z'), $2, $3::timestamptz, $4)`,
  [allocs[`${pid}:${deal}`], status, sentAt, skip]);

before(async () => {
  ({ pool, rpc } = await h.setupDb());
  await h.reset(pool);
  // Hosts: pets x3, books x2 (H1..H5). H6 (books), H7 (toys), H8 (gifts), H9 (none) join in the category test.
  const cats = { H1: 'pets', H2: 'books_stationery', H3: 'pets', H4: 'pets', H5: 'books_stationery',
                 H6: 'books_stationery', H7: 'toys_games', H8: 'gifts', H9: null };
  for (const [k, c] of Object.entries(cats)) H[k] = await h.shop(pool, `${k.toLowerCase()}-secret-host.myshopify.com`, { categories: c ? [c] : [] });
  ADV = await h.shop(pool, 'alpha.myshopify.com', { categories: ['fashion_apparel'] });
  ADV2 = await h.shop(pool, 'gamma.myshopify.com', { categories: ['gifts'] });
  await pool.query(`update t_shop_install set is_advertiser = true, advertiser_enabled_at = now() where id = any($1)`, [[ADV, ADV2]]);
  A = await h.brand(pool, 'Alpha', { categories: ['fashion_apparel'], shopId: ADV });
  C = await h.brand(pool, 'Gamma', { categories: ['gifts'], shopId: ADV2 });
  dA = await h.deal(pool, A, { title: 'Alpha 10%' });
  dA2 = await h.deal(pool, A, { title: 'Alpha 200 off' });
  dC = await h.deal(pool, C, { title: 'Gamma gift' });

  // Serves: dA x6 (days 1 and 2), dA2 x1, dC x2 (another advertiser; never in Alpha's numbers)
  await serve('o1', dA, H.H1, '2026-11-01T10:00:00Z', 'a000000000000001');
  await serve('o2', dA, H.H1, '2026-11-01T11:00:00Z', 'a000000000000002');
  await serve('o3', dA, H.H2, '2026-11-01T23:50:00Z', 'a000000000000003'); // 05:20 IST on 11-02: still 11-01 UTC
  await serve('o4', dA, H.H3, '2026-11-02T12:00:00Z', 'a000000000000004');
  await serve('o5', dA, H.H4, '2026-11-02T13:00:00Z', 'a000000000000005');
  await serve('o6', dA, H.H5, '2026-11-02T14:00:00Z', 'a000000000000006');
  await serve('o1', dA2, H.H1, '2026-11-01T10:00:00Z', 'a000000000000007');
  await serve('o1', dC, H.H1, '2026-11-01T10:00:00Z', 'c000000000000001');
  await serve('o7', dC, H.H2, '2026-11-01T10:00:00Z', 'c000000000000002');

  // Claims (expiry = the buyer's own code expiry)
  await claim('o1', dA, H.H1, '2026-11-01T10:00:00Z', '2026-11-20T10:00:00Z', true);
  await claim('o2', dA, H.H1, '2026-11-01T11:00:00Z', '2026-11-20T11:00:00Z');
  await claim('o3', dA, H.H2, '2026-11-01T23:55:00Z', '2027-01-30T00:00:00Z');   // not expired yet
  await claim('o4', dA, H.H3, '2026-11-02T12:00:00Z', '2026-11-25T12:00:00Z');
  await claim('o7', dC, H.H2, '2026-11-01T10:05:00Z', '2026-11-20T10:00:00Z');

  // Shop clicks: first click per served (order, offer) pair counts once, on its day
  await ev('shop_click', 'o1', dA, '2026-11-01T10:10:00Z', 'auto');
  await ev('shop_click', 'o1', dA, '2026-11-02T09:00:00Z', 'auto');   // repeat: ignored
  await ev('shop_click', 'o2', dA, '2026-11-01T11:10:00Z', 'copy');
  await ev('shop_click', 'o3', dA, '2026-11-02T08:00:00Z', 'copy');
  await ev('shop_click', 'o1', dA2, '2026-11-01T10:20:00Z', 'auto');
  await ev('shop_click', 'o9', dA, '2026-11-01T12:00:00Z', 'auto');   // never served: /track noise, ignored
  await ev('shop_click', 'o7', dC, '2026-11-01T10:30:00Z', 'link');

  // Redemptions on Alpha's store: o1 confirmed 1000 (4 days after its claim), o2 reversed, o4 confirmed 500 (8 days)
  await redeem('o1', dA, H.H1, 9001, 1000, 'confirmed', '2026-11-05T10:00:00Z');
  await redeem('o2', dA, H.H1, 9002, 800, 'reversed', '2026-11-06T10:00:00Z');
  await redeem('o4', dA, H.H3, 9004, 500, 'confirmed', '2026-11-10T12:00:00Z');

  // Attributed orders: o1 token+code confirmed, o5 token-only confirmed, o6 pending, o3 reversed
  await attributed(9001, 'o1', dA, 'token_and_code', 1000, 'confirmed', '2026-11-05T10:00:00Z', '2026-11-01T10:00:00Z');
  await attributed(9005, 'o5', dA, 'token', 700, 'confirmed', '2026-11-07T10:00:00Z', '2026-11-02T13:00:00Z');
  await attributed(9006, 'o6', dA, 'token', 300, 'pending', '2026-11-07T11:00:00Z', '2026-11-02T14:00:00Z', 'link');
  await attributed(9003, 'o3', dA, 'token', 400, 'reversed', '2026-11-08T10:00:00Z', '2026-11-01T23:50:00Z');

  // Reminders: o4 sent 11-08 then used 11-10 (counts); o2 sent 11-15 (its redemption is reversed: no); o3 skipped
  await outbox('o4', dA, 'sent', '2026-11-08T09:00:00Z');
  await outbox('o2', dA, 'sent', '2026-11-15T09:00:00Z');
  await outbox('o3', dA, 'skipped', null, 'unsubscribed');

  await rpc('fn_refresh_daily_metrics', { p_from: range.from, p_to: range.to });
});
after(async () => { await pool.end(); });

const get = async (shopId, o) => {
  const r = await getMetrics(rpc, shopId, new URLSearchParams({ ...range, ...o }), '2026-12-02');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const SHARED = ['serves', 'claims', 'verifiedClaims', 'redemptions', 'reversals', 'redeemedGmv', 'shopClicks', 'attributedOrders'];
const pick = (m, keys) => Object.fromEntries(keys.map((k) => [k, m[k]]));

describe('exact numbers (advertiser Alpha, Nov 2026)', () => {
  test('advertiser totals: every metric', async () => {
    const t = (await get(ADV, { role: 'advertiser' })).totals;
    assert.deepEqual(t, {
      impressions: null, clicks: null, serves: 7, claims: 4, verifiedClaims: 1, redemptions: 2, reversals: 1,
      redeemedGmv: 1500, hostEarnings: null, advertiserSpend: 0, clickRate: null, claimRate: 0.5714, redemptionRate: 0.5,
      shopClicks: 4, autoApplyShare: 0.5, attributedOrders: 2,
      remindersSent: 2, redeemedAfterReminder: 1, redeemedAfterReminderRate: 0.5,
      expiredClaims: 3, expiredUnused: 1, expiredUnusedRate: 0.3333, daysToRedeem: 6,
    });
  });

  test('advertiser by offer: per-offer numbers and days to redeem', async () => {
    const m = await get(ADV, { role: 'advertiser', groupBy: 'deal' });
    assert.deepEqual(m.rows.map((r) => [r.key, r.label, r.serves, r.claims, r.shopClicks, r.autoApplyShare, r.attributedOrders,
      r.remindersSent, r.expiredUnused, r.daysToRedeem]), [
      [String(dA), 'Alpha 10%', 6, 4, 3, 0.3333, 2, 2, 1, 6],
      [String(dA2), 'Alpha 200 off', 1, 0, 1, 1, 0, 0, 0, null],
    ]);
  });

  test('advertiser by day: UTC buckets (late-evening UTC events stay on their UTC day)', async () => {
    const m = await get(ADV, { role: 'advertiser', groupBy: 'day' });
    assert.equal(m.rows.length, 30);
    const d = Object.fromEntries(m.rows.map((r) => [r.key, r]));
    assert.deepEqual(pick(d['2026-11-01'], ['serves', 'claims', 'shopClicks']), { serves: 4, claims: 3, shopClicks: 3 });
    assert.deepEqual(pick(d['2026-11-02'], ['serves', 'claims', 'shopClicks']), { serves: 3, claims: 1, shopClicks: 1 });
    assert.deepEqual(pick(d['2026-11-05'], ['redemptions', 'attributedOrders', 'redeemedGmv']), { redemptions: 1, attributedOrders: 1, redeemedGmv: 1000 });
    assert.equal(d['2026-11-07'].attributedOrders, 1);
    assert.equal(d['2026-11-08'].attributedOrders, 0, 'reversed attributed order never counts');
    assert.deepEqual(pick(d['2026-11-08'], ['remindersSent', 'redeemedAfterReminder']), { remindersSent: 1, redeemedAfterReminder: 1 });
    assert.deepEqual(pick(d['2026-11-15'], ['remindersSent', 'redeemedAfterReminder']), { remindersSent: 1, redeemedAfterReminder: 0 });
    assert.deepEqual(pick(d['2026-11-20'], ['expiredClaims', 'expiredUnused']), { expiredClaims: 2, expiredUnused: 1 });
    assert.deepEqual(pick(d['2026-11-25'], ['expiredClaims', 'expiredUnused']), { expiredClaims: 1, expiredUnused: 0 });
  });

  test('one offer only (dealId)', async () => {
    const m = await get(ADV, { role: 'advertiser', dealId: String(dA2) });
    assert.equal(m.dealId, String(dA2));
    assert.deepEqual(pick(m.totals, ['serves', 'claims', 'shopClicks', 'daysToRedeem']), { serves: 1, claims: 0, shopClicks: 1, daysToRedeem: null });
  });

  test('host H1: shared metrics, advertiser-only fields are null', async () => {
    const t = (await get(H.H1, { role: 'host' })).totals;
    assert.deepEqual(pick(t, [...SHARED, 'autoApplyShare']), {
      serves: 4, claims: 2, verifiedClaims: 1, redemptions: 1, reversals: 1, redeemedGmv: 1000, shopClicks: 3,
      attributedOrders: 1, autoApplyShare: 0.6667 });
    for (const k of ['remindersSent', 'redeemedAfterReminder', 'redeemedAfterReminderRate', 'expiredClaims', 'expiredUnused',
      'expiredUnusedRate', 'daysToRedeem', 'advertiserSpend']) assert.equal(t[k], null, k);
  });
});

describe('host and advertiser agree', () => {
  test('sum over every host of the per-brand row for Alpha == advertiser totals, for every shared metric', async () => {
    const adv = (await get(ADV, { role: 'advertiser' })).totals;
    const sum = Object.fromEntries(SHARED.map((k) => [k, 0]));
    for (const host of Object.values(H)) {
      for (const r of (await get(host, { role: 'host', groupBy: 'brand' })).rows.filter((x) => x.key === String(A))) {
        for (const k of SHARED) sum[k] += r[k];
      }
    }
    assert.deepEqual(sum, pick(adv, SHARED));
  });

  test('per offer: host deal rows summed == advertiser deal rows', async () => {
    const adv = (await get(ADV, { role: 'advertiser', groupBy: 'deal' })).rows;
    for (const d of [dA, dA2]) {
      const sum = Object.fromEntries(SHARED.map((k) => [k, 0]));
      for (const host of Object.values(H)) {
        for (const r of (await get(host, { role: 'host', groupBy: 'deal' })).rows.filter((x) => x.key === String(d))) {
          for (const k of SHARED) sum[k] += r[k];
        }
      }
      assert.deepEqual(sum, pick(adv.find((r) => r.key === String(d)), SHARED), `deal ${d}`);
    }
  });

  test("another advertiser's offer is invisible to Alpha, even by dealId", async () => {
    const m = await get(ADV, { role: 'advertiser', dealId: String(dC) });
    assert.equal(m.totals.serves, 0);
    assert.equal(m.totals.claims, 0);
    const g = (await get(ADV2, { role: 'advertiser' })).totals;
    assert.deepEqual(pick(g, ['serves', 'claims', 'shopClicks']), { serves: 2, claims: 1, shopClicks: 1 });
  });
});

describe('privacy: no host identifier reaches an advertiser', () => {
  const HOST_PATTERNS = /secret-host|myshopify|host_?shop|hostShopId|shop_id|domain/i;

  test('every advertiser grouping and filter is free of host names, domains and ids', async () => {
    const hostIds = new Set(Object.values(H).map(String));
    for (const groupBy of ['day', 'brand', 'deal', 'host_category']) {
      for (const extra of [{}, { dealId: String(dA) }]) {
        const m = await get(ADV, { role: 'advertiser', groupBy, ...extra });
        assert.doesNotMatch(JSON.stringify(m), HOST_PATTERNS, `${groupBy} ${JSON.stringify(extra)}`);
        if (groupBy === 'host_category') for (const r of m.rows) assert.ok(!hostIds.has(r.key), 'a host id used as a key');
      }
    }
  });

  test('host categories with fewer than 3 stores are merged; a 1 or 2 store remainder merges everything', async () => {
    // pets: H1, H3, H4 (3 stores); books: H2, H5 (2) -> remainder of 2 stores -> one "Other stores" row
    const m = await get(ADV, { role: 'advertiser', groupBy: 'host_category' });
    assert.deepEqual(m.rows.map((r) => [r.key, r.label, r.serves, r.claims]), [['_other', 'Other stores', 7, 4]]);
  });

  test('with 3+ stores per group, categories show by label and the rest is "Other stores"', async () => {
    await serve('o10', dA, H.H6, '2026-11-03T10:00:00Z');   // books now has 3 stores
    await serve('o11', dA, H.H7, '2026-11-03T10:00:00Z');   // toys 1, gifts 1, no category 1 -> other with 3 stores
    await serve('o12', dA, H.H8, '2026-11-03T10:00:00Z');
    await serve('o13', dA, H.H9, '2026-11-03T10:00:00Z');
    await rpc('fn_refresh_daily_metrics', { p_from: '2026-11-03', p_to: '2026-11-03' });
    const m = await get(ADV, { role: 'advertiser', groupBy: 'host_category' });
    assert.deepEqual(m.rows.map((r) => [r.key, r.label, r.serves, r.claims]), [
      ['pets', 'Pets', 5, 3], ['books_stationery', 'Books and stationery', 3, 1], ['_other', 'Other stores', 3, 0]]);
    assert.equal(m.rows.reduce((s, r) => s + r.serves, 0), (await get(ADV, { role: 'advertiser' })).totals.serves);
    await pool.query(`delete from t_offer_serve where order_public_id in ('o10','o11','o12','o13')`);
    await rpc('fn_refresh_daily_metrics', { p_from: '2026-11-03', p_to: '2026-11-03' });
  });

  test('hosts cannot group by host category; advertisers without Publish offers get 403', async () => {
    const r = await getMetrics(rpc, H.H1, new URLSearchParams({ role: 'host', groupBy: 'host_category' }));
    assert.deepEqual([r.status, r.body.error], [400, 'invalid_group_by']);
    const n = await getMetrics(rpc, H.H1, new URLSearchParams({ role: 'advertiser' }));
    assert.deepEqual([n.status, n.body.error], [403, 'advertiser_not_enabled']);
    await pool.query('update t_shop_install set advertiser_enabled_at = null where id = $1', [ADV2]);
    const g = await getMetrics(rpc, ADV2, new URLSearchParams({ role: 'advertiser' }));
    assert.equal(g.status, 403);
    assert.deepEqual(await rpc('fn_redeem_days', { p_shop_id: ADV2, p_from: range.from, p_to: range.to, p_deal_id: null }), []);
    await pool.query('update t_shop_install set advertiser_enabled_at = now() where id = $1', [ADV2]);
    const bad = await getMetrics(rpc, ADV, new URLSearchParams({ role: 'advertiser', dealId: '12x' }));
    assert.deepEqual([bad.status, bad.body.error], [400, 'invalid_deal']);
  });
});

describe('exactly once and late facts', () => {
  const dump = async () => (await pool.query(
    `select day, host_shop_id, brand_id, deal_id, impressions, clicks, serves, claims, verified_claims, redemptions, reversals,
            redeemed_gmv, shop_clicks, shop_clicks_auto, attributed_orders, reminders_sent, redeemed_after_reminder,
            expired_claims, expired_unused
       from t_daily_metrics order by 1, 2, 3, 4`)).rows;

  test('refreshing the same days again gives identical rows', async () => {
    const before = await dump();
    await rpc('fn_refresh_daily_metrics', { p_from: range.from, p_to: range.to });
    await rpc('fn_refresh_daily_metrics', { p_from: '2026-11-05', p_to: '2026-11-08' });
    assert.deepEqual(await dump(), before);
  });

  test('tick re-rolls old days touched by late confirmations, reversals and clicks', async () => {
    await pool.query(`insert into t_metrics_rollup_state (id, last_run_at) values (1, now())
                      on conflict (id) do update set last_run_at = now()`);
    // o6's attributed order (11-07) is confirmed late; o4's redemption (11-10) is refunded in full now
    await pool.query(`update t_attributed_order set status = 'confirmed', confirmed_at = now(), updated_at = now() where order_id = 9006`);
    await pool.query(`update t_redemption set status = 'reversed', reverse_reason = 'refunded_full', reversed_at = now() where order_id = 9004`);
    const n = await rpc('fn_metrics_rollup_tick', {});
    assert.ok(n >= 5, `days re-rolled: ${n}`); // today, yesterday, 11-07, 11-10, 11-08 (reminder), 11-25 (expiry)
    const t = (await get(ADV, { role: 'advertiser' })).totals;
    assert.deepEqual(pick(t, ['attributedOrders', 'redemptions', 'reversals', 'redeemedGmv', 'redeemedAfterReminder', 'expiredUnused', 'daysToRedeem']),
      { attributedOrders: 3, redemptions: 1, reversals: 2, redeemedGmv: 1000, redeemedAfterReminder: 0, expiredUnused: 2, daysToRedeem: 4 });
    const host = (await get(H.H5, { role: 'host', groupBy: 'brand' })).rows.find((r) => r.key === String(A));
    assert.equal(host.attributedOrders, 1, 'the late order counts for the host that served it');
    // a second tick with nothing new changes nothing
    const snap = await dump();
    await rpc('fn_metrics_rollup_tick', {});
    assert.deepEqual((await dump()).filter((r) => r.day < new Date('2026-11-30')), snap.filter((r) => r.day < new Date('2026-11-30')));
  });

  test('founder diagnostics: reminders, skips, unsubscribe rate, auto-apply share, learning consent rate', async () => {
    await pool.query(`insert into t_email_suppression (contact_hash, reason, created_at) values (repeat('ab', 32), 'unsubscribe', '2026-11-16T00:00:00Z')`);
    const m = await rpc('fn_internal_metrics', { p_from: range.from, p_to: range.to });
    assert.deepEqual(pick(m, ['remindersSent', 'unsubscribes', 'unsubscribeRate', 'shopClicks', 'autoApplyShare',
      'redeemedAfterReminderRate', 'enabledAdvertisers', 'learningConsentRate']),
      { remindersSent: 2, unsubscribes: 1, unsubscribeRate: 0.5, shopClicks: 5, autoApplyShare: 0.4,
        redeemedAfterReminderRate: 0, enabledAdvertisers: 2, learningConsentRate: 0 });
    assert.deepEqual(m.remindersSkipped, { unsubscribed: 1 });
  });
});
