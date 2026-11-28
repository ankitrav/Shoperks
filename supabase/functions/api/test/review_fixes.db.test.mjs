// Tests for the fixes made after the independent Update 1 review (docs/v2/review/REVIEW_U1.md):
// migration 012 plus the api changes. Local Postgres only (same server as the rest of the api suite).
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import {
  clientIp, HOST_CLAIM_SLACK, handleClaim, handleIngest, handleOffers, handlePx, ipHashFrom, publicId, RATE_LIMITS,
  withinLimits,
} from '../lib/handlers.ts';
import { hostBrandList } from '../lib/selection.ts';
import * as h from './helpers.mjs';

const HOST = 'fix-host.myshopify.com';
let pool, rpc, H, A, dA;
let seq = 7000;

before(async () => { const db = await h.setupDb(); pool = db.pool; rpc = db.rpc; });
after(async () => { await pool.end(); });
beforeEach(async () => {
  await h.reset(pool);
  await pool.query('truncate t_api_rate, t_gdpr_request restart identity');
  H = await h.shop(pool, HOST, { categories: ['beauty_skincare'], currency: 'INR' });
  A = await h.brand(pool, 'Alpha', { categories: ['fashion_apparel'] });
  dA = await h.deal(pool, A);
});

async function ingest(o = {}, meta) {
  const body = { storeType: 'shopify', shopDomain: o.shop ?? HOST, orderIdentifier: String(o.id ?? ++seq) };
  if (o.amount !== undefined) body.amount = o.amount;
  if (o.currency !== undefined) body.currency = o.currency;
  const r = await handleIngest(rpc, body, meta);
  return r;
}
const claim = (pid, dealId, email, meta) => handleClaim(rpc, { pid, dealId, email, consent: true, consentVersion: '2026-12-01' }, meta);

describe('M5 volume limits (fn_rate_check)', () => {
  test('fn_rate_check counts per key and window, and answers false over the limit', async () => {
    const hit = () => rpc('fn_rate_check', { p_keys: ['k1', 'k2'], p_limits: [2, 5], p_windows: [600, 600] });
    assert.equal(await hit(), true);
    assert.equal(await hit(), true);
    assert.equal(await hit(), false, 'k1 is over 2');
    const { rows } = await pool.query(`select bucket, hits from t_api_rate order by bucket`);
    assert.deepEqual(rows.map((r) => [r.bucket, r.hits]), [['k1', 3], ['k2', 3]]);
    assert.equal(await rpc('fn_rate_check', { p_keys: [], p_limits: [], p_windows: [] }), true);
  });

  test('t_api_rate and fn_rate_check are not reachable by anon', async () => {
    const c = await pool.connect();
    try {
      await c.query('set role anon');
      await assert.rejects(c.query(`select public.fn_rate_check(array['x'], array[1], array[60])`), /permission denied/);
      await c.query('reset role');
      await pool.query(`insert into t_api_rate (bucket, window_start, hits) values ('secret', now(), 1)`);
      await c.query('set role anon');
      assert.equal((await c.query('select count(*)::int n from public.t_api_rate')).rows[0].n, 0, 'RLS hides rows');
    } finally { await c.query('reset role'); c.release(); }
  });

  test('/claim: one IP hash is capped across many fake orders (429 rate_limited)', async () => {
    const meta = { ipHash: 'ip-abc' };
    const [limit] = RATE_LIMITS.claimPerIp;
    let ok = 0, limited = 0;
    for (let i = 0; i < limit + 3; i++) {
      const pid = (await ingest({ id: `55${i}` })).body.pid;
      const r = await claim(pid, dA, `bot${i}@example.com`, meta);
      if (r.status === 200) ok++;
      if (r.status === 429) { limited++; assert.equal(r.body.error, 'rate_limited'); }
    }
    assert.equal(ok, limit);
    assert.equal(limited, 3);
    // Another client is not affected.
    const pid = (await ingest()).body.pid;
    assert.equal((await claim(pid, dA, 'real@example.com', { ipHash: 'ip-other' })).status, 200);
  });

  test('R3: reveal attempts on one order are capped at a few per day, every miss looks the same', async () => {
    const pid = (await ingest()).body.pid;
    const unknown = publicId('shopify', 'no-such-order', HOST);
    const missUnknown = await handleClaim(rpc, { pid: unknown, email: 'x@example.com', reveal: true });
    assert.equal((await claim(pid, dA, 'buyer@example.com')).status, 200);
    const [limit] = RATE_LIMITS.revealPerPid;
    const answers = [];
    for (let i = 0; i < limit + 2; i++) {
      answers.push(await handleClaim(rpc, { pid, email: `guess${i}@example.com`, reveal: true }));
    }
    // Wrong email on a claimed order, and an order with no claim at all: identical status and body.
    assert.deepEqual(answers[0], missUnknown);
    assert.deepEqual(answers[0], { status: 404, body: { error: 'no_matching_claim' } });
    assert.deepEqual(answers.map((a) => a.status), [...Array(limit).fill(404), 429, 429]);
    // The budget is spent: even the right email has to wait (an attacker cannot tell a hit from a miss
    // by timing the cap), and /claim on that order with other emails spends the same budget.
    assert.equal((await handleClaim(rpc, { pid, email: 'buyer@example.com', reveal: true })).status, 429);
    assert.equal((await claim(pid, dA, 'guess-claim@example.com')).status, 429);
  });

  test('R3: /claim attempts on an already-claimed order spend the reveal budget too', async () => {
    const pid = (await ingest()).body.pid;
    await claim(pid, dA, 'buyer@example.com');
    const [limit] = RATE_LIMITS.revealPerPid;
    const st = [];
    for (let i = 0; i < limit + 1; i++) st.push((await claim(pid, dA, `probe${i}@example.com`)).status);
    assert.deepEqual(st, [...Array(limit).fill(409), 429]);
  });

  test('R3: per-IP reveal budget across many orders', async () => {
    const meta = { ipHash: 'ip-reveal' };
    const [limit] = RATE_LIMITS.revealPerIp;
    let last;
    for (let i = 0; i < limit + 1; i++) {
      const pid = (await ingest({ id: `66${i}` })).body.pid;
      last = await handleClaim(rpc, { pid, email: 'a@example.com', reveal: true }, meta);
    }
    assert.equal(last.status, 429);
  });

  test('/ingest: per IP hash and per pid caps', async () => {
    const [pidLimit] = RATE_LIMITS.ingestPerPid;
    const statuses = [];
    for (let i = 0; i < pidLimit + 1; i++) statuses.push((await ingest({ id: '777' })).status);
    assert.equal(statuses.filter((s) => s === 201).length, pidLimit);
    assert.equal(statuses.at(-1), 429);

    const [ipLimit] = RATE_LIMITS.ingestPerIp;
    const meta = { ipHash: 'ip-ingest' };
    let last;
    for (let i = 0; i < ipLimit + 1; i++) last = await ingest({ id: `88${i}` }, meta);
    assert.equal(last.status, 429);
    const n = (await pool.query(`select count(*)::int n from t_order_ingest_log where order_identifier like '88%'`)).rows[0].n;
    assert.equal(n, ipLimit, 'the over-limit order is not stored');
  });

  test('a broken limiter never blocks buyers', async () => {
    const failing = async (fn, args) => { if (fn === 'fn_rate_check') throw new Error('down'); return rpc(fn, args); };
    assert.equal(await withinLimits(failing, [['k', [1, 60]]]), true);
  });

  test('R1: client IP comes only from CF-Connecting-IP; X-Forwarded-For is ignored; bad values give no key', async () => {
    const H1 = (h) => new Headers(h);
    assert.equal(clientIp(H1({ 'cf-connecting-ip': '203.0.113.9' })), '203.0.113.9');
    assert.equal(clientIp(H1({ 'cf-connecting-ip': '2001:DB8::1' })), '2001:db8::1');
    // Spoofed X-Forwarded-For (first entry is client-controlled) never decides the key.
    assert.equal(clientIp(H1({ 'x-forwarded-for': '1.2.3.4, 203.0.113.9' })), null);
    assert.equal(clientIp(H1({ 'x-real-ip': '1.2.3.4' })), null);
    const a = await ipHashFrom(H1({ 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '1.1.1.1' }), 's1');
    const b = await ipHashFrom(H1({ 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '9.9.9.9' }), 's1');
    assert.equal(a, b, 'changing X-Forwarded-For does not give a fresh bucket');
    assert.notEqual(a, await ipHashFrom(H1({ 'cf-connecting-ip': '203.0.113.9' }), 's2'), 'salted');
    assert.doesNotMatch(a, /203/);
    for (const bad of ['', 'unknown', '1.2.3.4, 5.6.7.8', '999.1.1.1', '<script>', 'a'.repeat(80)]) {
      assert.equal(await ipHashFrom(H1({ 'cf-connecting-ip': bad }), 's1'), null, JSON.stringify(bad));
    }
    assert.equal(await ipHashFrom(H1({}), 's1'), null);
  });

  test('R1: per-host daily claim cap = impressions today + slack, whatever IP keys are sent', async () => {
    // Fake orders, each from a "different" client (no IP key at all, the safe fallback).
    let ok = 0, limited = 0;
    for (let i = 0; i < HOST_CLAIM_SLACK + 3; i++) {
      const pid = (await ingest({ id: `44${i}` })).body.pid;
      const r = await claim(pid, dA, `bot${i}@example.com`, { ipHash: `spoof-${i}` });
      if (r.status === 200) ok++;
      if (r.status === 429) limited++;
    }
    assert.equal(ok, HOST_CLAIM_SLACK);
    assert.equal(limited, 3);
    // Real traffic raises the cap: a banner view (impression) lets one more claim through.
    const order = String(++seq);
    await handlePx(rpc, new URLSearchParams({ shop: HOST, order }));
    assert.equal((await claim(publicId('shopify', order, HOST), dA, 'real@example.com')).status, 200);
    // Another host is not affected.
    const OTHER = 'cap-other.myshopify.com';
    await h.shop(pool, OTHER, { categories: ['gifts'] });
    const p2 = (await ingest({ shop: OTHER, id: '1' })).body.pid;
    assert.equal((await claim(p2, dA, 'x@example.com')).status, 200);
  });

  test('R4: /px impressions capped per IP hash; the icon always loads', async () => {
    const meta = { ipHash: 'ip-px' };
    const [limit] = RATE_LIMITS.pxPerIp;
    for (let i = 0; i < limit + 5; i++) {
      const r = await handlePx(rpc, new URLSearchParams({ shop: HOST, order: `33${i}` }), meta);
      assert.equal(r.status, 302);
    }
    const n = (await pool.query(`select count(*)::int n from t_event_log where event_type = 'impression'`)).rows[0].n;
    assert.equal(n, limit);
    // Preview pings are not counted against the buyer limit and still work.
    await pool.query('update t_shop_install set block_seen_at = null where id = $1', [H]);
    await handlePx(rpc, new URLSearchParams({ shop: HOST, preview: '1' }), meta);
    assert.ok((await pool.query('select block_seen_at from t_shop_install where id = $1', [H])).rows[0].block_seen_at);
  });
});

describe('M5 claim codes go only to the claiming contact', () => {
  test('reveal needs the email that claimed; never creates a claim', async () => {
    const pid = (await ingest()).body.pid;
    assert.equal((await handleClaim(rpc, { pid, email: 'a@example.com', reveal: true })).status, 404, 'nothing to reveal yet');
    assert.equal((await pool.query('select count(*)::int n from t_coupon_allocation')).rows[0].n, 0);
    const c = await claim(pid, dA, 'a@example.com');
    const r = await handleClaim(rpc, { pid, email: ' A@Example.com ', reveal: true });
    assert.equal(r.status, 200);
    assert.equal(r.body.code, c.body.code);
  });

  test('after customers/redact the code cannot be revealed or re-claimed by anyone', async () => {
    const pid = (await ingest()).body.pid;
    await claim(pid, dA, 'gone@example.com');
    await rpc('fn_customer_redact', { p_shop_domain: HOST, p_email: 'gone@example.com', p_contact_hash: '' });
    assert.equal((await handleClaim(rpc, { pid, email: 'gone@example.com', reveal: true })).status, 404);
    const again = await claim(pid, dA, 'gone@example.com');
    assert.equal(again.status, 409);
    assert.equal(again.body.claimed.code, null);
  });

  test('/offers on a claimed order carries no code (unique-code deal too)', async () => {
    const U = await h.brand(pool, 'Uniq', { categories: ['gifts'] });
    const dU = await h.deal(pool, U, { codeMode: 'unique' });
    const adv = await h.shop(pool, 'uniq-adv.myshopify.com', { categories: ['gifts'] });
    await pool.query(`insert into t_issued_code (deal_id, advertiser_shop_id, code, status)
                      values ($1, $2, 'UNIQ-1', 'available'), ($1, $2, 'UNIQ-2', 'available')`, [dU, adv]);
    const pid = (await ingest()).body.pid;
    // Update 2 (WP18): unique codes only for orders confirmed by the host's orders/create webhook (t_host_order).
    assert.equal((await claim(pid, dU, 'u@example.com')).body.error, 'order_unverified');
    await pool.query(`insert into t_host_order (shop_id, order_id, order_public_id, total_price, currency, order_created_at)
                      values ($1, $2, $3, 100, 'INR', now())`, [H, seq, pid]);
    const c = await claim(pid, dU, 'u@example.com');
    assert.equal(c.body.code, 'UNIQ-1');
    const r = await handleOffers(rpc, new URLSearchParams({ pid }));
    assert.equal(r.body.claimed.dealId, dU);
    assert.doesNotMatch(JSON.stringify(r.body), /UNIQ/);
  });
});

describe('M2 currency', () => {
  test('ingest with a currency and no amount fills the currency; a later amount does not wipe it', async () => {
    const order = String(++seq);
    await handlePx(rpc, new URLSearchParams({ shop: HOST, order }));
    const pid = publicId('shopify', order, HOST);
    await ingest({ id: order, currency: 'usd' });
    let p = (await pool.query('select payload from t_order_ingest_log where public_id = $1', [pid])).rows[0].payload;
    assert.equal(p.currency, 'USD');
    await ingest({ id: order, amount: 500 });
    p = (await pool.query('select payload from t_order_ingest_log where public_id = $1', [pid])).rows[0].payload;
    assert.equal(p.currency, 'USD', 'amount without currency keeps the known currency');
    assert.equal(Number(p.amount), 500);
  });

  test('order without a currency uses the shop currency, so /offers and /host/brands agree', async () => {
    await pool.query(`update t_shop_install set currency = 'USD' where id = $1`, [H]);
    await pool.query(`update t_partner_deal set currency = 'INR' where id = $1`, [dA]);
    const order = String(++seq);
    await handlePx(rpc, new URLSearchParams({ shop: HOST, order }));
    const r = await handleOffers(rpc, new URLSearchParams({ pid: publicId('shopify', order, HOST) }));
    assert.deepEqual(r.body.offers, []);
    const row = hostBrandList(await rpc('fn_host_brand_context', { p_shop_id: H })).find((b) => b.brandId === String(A));
    assert.equal(row.visible, false);
    assert.equal(row.reason, 'currency_mismatch');
    // and in the matching currency both say yes
    await pool.query(`update t_partner_deal set currency = 'USD' where id = $1`, [dA]);
    const r2 = await handleOffers(rpc, new URLSearchParams({ pid: publicId('shopify', order, HOST) }));
    assert.deepEqual(r2.body.offers.map((o) => o.dealId), [dA]);
  });
});

describe('M1 categories', () => {
  test('NULL elements rejected on insert and update (trigger and check constraint)', async () => {
    await assert.rejects(pool.query(`insert into t_partner_brand (store_type, store_identifier, name, website, categories)
      values ('shopify', 'n.myshopify.com', 'N', 'https://n.example', array['gifts', null])`), /null category|ck_brand/);
    await assert.rejects(pool.query(`update t_shop_install set categories = array['gifts', null] where id = $1`, [H]), /null category|ck_shop/);
    // the constraint holds even with the trigger disabled
    await pool.query('alter table t_partner_brand disable trigger trg_brand_categories');
    try {
      await assert.rejects(pool.query(`update t_partner_brand set categories = array[null]::text[] where id = $1`, [A]), /ck_brand_categories_no_null/);
    } finally { await pool.query('alter table t_partner_brand enable trigger trg_brand_categories'); }
  });
});

describe('L3 unknown domains', () => {
  test('v1 brand stores still ingest (redemption tracking), unknown domains do not', async () => {
    await h.brand(pool, 'Store', { storeIdentifier: 'v1brand.myshopify.com', categories: ['gifts'] });
    await ingest({ shop: 'v1brand.myshopify.com', id: '42', amount: 999, currency: 'INR' });
    await ingest({ shop: 'nobody.myshopify.com', id: '43', amount: 999, currency: 'INR' });
    const { rows } = await pool.query('select store_identifier from t_order_ingest_log order by 1');
    assert.deepEqual(rows.map((r) => r.store_identifier), ['v1brand.myshopify.com']);
    assert.equal((await pool.query('select count(*)::int n from t_partner_order')).rows[0].n, 1);
  });
});

describe('L1 customers/redact', () => {
  test('orders_to_redact pids remove a claim made with another email on that order (same shop only)', async () => {
    const OTHER = 'other-fix.myshopify.com';
    await h.shop(pool, OTHER, { categories: ['gifts'] });
    const p1 = (await ingest({ id: '9001' })).body.pid;
    const p2 = (await ingest({ id: '9001', shop: OTHER })).body.pid;
    await claim(p1, dA, 'alias@example.com');
    await claim(p2, dA, 'alias2@example.com');
    const n = await rpc('fn_customer_redact', {
      p_shop_domain: HOST, p_email: 'person@example.com', p_contact_hash: '',
      p_pids: [publicId('shopify', '9001', HOST)],
    });
    assert.equal(Number(n), 1);
    const { rows } = await pool.query('select order_public_id, contact_email from t_coupon_allocation order by id');
    assert.equal(rows[0].contact_email, null);
    assert.equal(rows[1].contact_email, 'alias2@example.com', 'the other shop keeps its claim');
  });
});

describe('M3 host_shop_id on v1-path claims', () => {
  test('fn_allocate_coupon (live v1 path) now gets host_shop_id, so metrics and redaction see it', async () => {
    const pid = (await ingest()).body.pid;
    await pool.query(`select * from fn_allocate_coupon($1, $2, 'hv1', 'v1@example.com', 'V1')`, [dA, pid]);
    const { rows } = await pool.query('select host_shop_id from t_coupon_allocation where order_public_id = $1', [pid]);
    assert.equal(Number(rows[0].host_shop_id), H);
  });
});

describe('H1 banner state', () => {
  test('fn_banner_state: live only with a category, offers on and installed', async () => {
    const s = async () => rpc('fn_banner_state', { p_shop_id: H });
    assert.equal((await s()).live, true);
    await h.settings(pool, H, { offersEnabled: false });
    assert.equal((await s()).live, false);
    await h.settings(pool, H, { offersEnabled: true });
    await pool.query(`update t_shop_install set categories = '{}' where id = $1`, [H]);
    assert.deepEqual(await s(), { live: false, hasCategories: false, offersEnabled: true, shopGid: null, needsSync: true });
    await pool.query(`update t_shop_install set categories = '{gifts}', uninstalled_at = now() where id = $1`, [H]);
    assert.equal((await s()).live, false);
  });
});

describe('H1 banner sync bookkeeping', () => {
  test('needsSync: never written, differs from live, reinstalled since, or older than a day', async () => {
    const s = async () => (await rpc('fn_banner_state', { p_shop_id: H })).needsSync;
    assert.equal(await s(), true, 'never written');
    await rpc('fn_banner_synced', { p_shop_id: H, p_enabled: true });
    assert.equal(await s(), false);
    await h.settings(pool, H, { offersEnabled: false });
    assert.equal(await s(), true, 'live changed outside the admin');
    await rpc('fn_banner_synced', { p_shop_id: H, p_enabled: false });
    assert.equal(await s(), false);
    await pool.query(`update t_shop_install set installed_at = now() + interval '1 second' where id = $1`, [H]);
    assert.equal(await s(), true, 'reinstalled after the last write');
    await rpc('fn_banner_synced', { p_shop_id: H, p_enabled: false });
    await pool.query(`update t_shop_install set installed_at = now() - interval '3 days', banner_synced_at = now() - interval '25 hours' where id = $1`, [H]);
    assert.equal(await s(), true, 'daily heal');
  });
});
