// WP10 (SCOPE_U2 3.5, review M5): unique codes only for host orders the host's store confirmed.
// Local Postgres; the just-in-time lookup is the real lookupHostOrder against the recorded-fixture fake Admin API.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { handleClaim, handleIngest } from '../lib/handlers.ts';
import { JIT_TIMEOUT_MS } from '../lib/verify.ts';
import { lookupHostOrder } from '../../_shared/orders.ts';
import { ShopifyClient } from '../../_shared/shopify.ts';
import { FakeAdmin } from '../../../tests/lib/fake_admin.ts';
import * as h from './helpers.mjs';

const HOST = 'jit-host.myshopify.com';
let pool, rpc, H, dU, dS, fake, seq = 4_400_000;

before(async () => { const db = await h.setupDb(); pool = db.pool; rpc = db.rpc; });
after(async () => { await pool.end(); });
beforeEach(async () => {
  await h.reset(pool);
  await pool.query('truncate t_api_rate restart identity');
  H = await h.shop(pool, HOST, { categories: ['beauty_skincare'] });
  await pool.query(`update t_shop_install set granted_scopes = 'read_orders' where id = $1`, [H]);
  const adv = await h.shop(pool, 'jit-adv.myshopify.com', { categories: ['fashion_apparel'] });
  const U = await h.brand(pool, 'Uniq', { categories: ['fashion_apparel'], shopId: adv });
  const S = await h.brand(pool, 'Shared', { categories: ['footwear'] });
  dU = await h.deal(pool, U, { codeMode: 'unique' });
  dS = await h.deal(pool, S, { code: 'SHARED10' });
  await h.uniqueCodes(pool, dU, adv, Array.from({ length: 20 }, (_, i) => `SPJIT${String(i + 1).padStart(5, '0')}`));
  fake = new FakeAdmin(HOST);
  fake.clock = Date.now(); // host orders older than 30 days never unlock a code (review U2 M3)
});

const lookupVia = (f) => async (host, orderId) =>
  lookupHostOrder(new ShopifyClient(host.domain, f.token, { fetch: f.fetch, sleep: f.sleep, maxRetries: 0 }), host.domain, orderId);
async function order() {
  const id = String(++seq);
  const r = await handleIngest(rpc, { storeType: 'shopify', shopDomain: HOST, orderIdentifier: id });
  return { id, pid: r.body.pid };
}
const claim = (pid, dealId, meta = {}, email = `b${seq}@ex.com`) =>
  handleClaim(rpc, { pid, dealId, email, consent: true, consentVersion: h.CONSENT_VERSION }, meta);

describe('verified claims for unique codes', () => {
  test('fabricated pid (no such order on the host store): never a unique code, even after many retries', async () => {
    const { pid } = await order();
    const meta = { orderLookup: lookupVia(fake) };
    for (let i = 0; i < 6; i++) {
      const r = await claim(pid, dU, meta);
      assert.equal(r.status, 409);
      assert.equal(r.body.error, 'order_unverified');
      assert.equal(r.body.retryAfter, 4);
      assert.equal(r.body.code, undefined);
    }
    assert.equal(fake.calls.length, 1, 'JIT lookup at most once per pid per minute');
    const n = await pool.query(`select count(*)::int n from t_coupon_allocation where order_public_id = $1`, [pid]);
    assert.equal(n.rows[0].n, 0);
  });

  test('webhook delayed: the JIT lookup finds the real order, stores it and the claim gets its code', async () => {
    const { id, pid } = await order();
    fake.addOrder({ id, total: '1499.00' });
    const r = await claim(pid, dU, { orderLookup: lookupVia(fake) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.code, /^SPJIT/);
    const ho = await pool.query(`select total_price, order_public_id from t_host_order where shop_id = $1`, [H]);
    assert.equal(Number(ho.rows[0].total_price), 1499);
    assert.equal(ho.rows[0].order_public_id, pid);
    const a = await pool.query(`select verified_at from t_coupon_allocation where order_public_id = $1`, [pid]);
    assert.ok(a.rows[0].verified_at, 'claim is verified');
  });

  test('webhook already arrived: no Admin API call at all', async () => {
    const { id, pid } = await order();
    await rpc('fn_order_apply', { p_shop_domain: HOST, p_order: { id, pid, totalPrice: '10', financialStatus: 'paid' } });
    const r = await claim(pid, dU, { orderLookup: lookupVia(fake) });
    assert.equal(r.status, 200);
    assert.equal(fake.calls.length, 0);
  });

  test('slow or failing Shopify: answers order_unverified within the 2 s budget', async () => {
    const { id, pid } = await order();
    fake.addOrder({ id });
    const slow = async () => new Promise((r) => setTimeout(() => r(null), JIT_TIMEOUT_MS + 2000));
    const t0 = Date.now();
    const r = await claim(pid, dU, { orderLookup: slow });
    assert.equal(r.body.error, 'order_unverified');
    assert.ok(Date.now() - t0 < JIT_TIMEOUT_MS + 1000);
    const { pid: pid2 } = await order();
    const r2 = await claim(pid2, dU, { orderLookup: async () => { throw new Error('token unavailable'); } });
    assert.equal(r2.body.error, 'order_unverified');
  });

  test('a lookup that returns another order (wrong id) is not trusted', async () => {
    const { pid } = await order();
    const r = await claim(pid, dU, { orderLookup: async () => ({ id: '1', pid: 'someone-else' }) });
    assert.equal(r.body.error, 'order_unverified');
  });

  test('host without read_orders: unique deal not available; shared deals unchanged', async () => {
    await pool.query(`update t_shop_install set granted_scopes = '' where id = $1`, [H]);
    const { pid } = await order();
    const r = await claim(pid, dU, { orderLookup: lookupVia(fake) });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, 'not_available');
    const s = await claim(pid, dS, {});
    assert.equal(s.status, 200);
    assert.equal(s.body.code, 'SHARED10');
  });

  test('no lookup wired (U1 env without token secrets): waits for the webhook', async () => {
    const { pid } = await order();
    assert.equal((await claim(pid, dU)).body.error, 'order_unverified');
  });
});
