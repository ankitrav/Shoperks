// Migration 025: a coupon that is already used or out of date is never handed out again (App Review, 2026-12-31).
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { handleClaim, handleIngest } from '../lib/handlers.ts';
import * as h from './helpers.mjs';

const HOST = 'used-host.myshopify.com';
let pool, rpc, H, dU, dS, dOther;
let seq = 700;
before(async () => { const db = await h.setupDb(); pool = db.pool; rpc = db.rpc; });
after(async () => { await pool.end(); });
beforeEach(async () => {
  await h.reset(pool);
  await pool.query('truncate t_api_rate, t_email_suppression restart identity cascade');
  H = await h.shop(pool, HOST, { categories: ['beauty_skincare'], currency: 'INR' });
  await h.verifyHost(pool, H);
  const adv = await h.shop(pool, 'used-adv.myshopify.com', { categories: ['gifts'] });
  const U = await h.brand(pool, 'Uniq', { categories: ['gifts'], shopId: adv, website: 'https://uniq.example.com' });
  dU = await h.deal(pool, U, { codeMode: 'unique' });
  dS = await h.deal(pool, await h.brand(pool, 'Shared', { categories: ['fashion_apparel'] }), { code: 'SHARED10' });
  dOther = await h.deal(pool, await h.brand(pool, 'Other', { categories: ['gifts'] }), { code: 'OTHER10' });
  const c = await pool.query(`insert into t_discount_cohort (deal_id, cohort_no, serve_from, serve_until, code_expires_at, status)
    values ($1, 1, now() - interval '1 day', now() + interval '5 days', now() + interval '25 days', 'live') returning id`, [dU]);
  for (const code of ['U-ONE', 'U-TWO', 'U-THREE']) {
    await pool.query(`insert into t_issued_code (deal_id, advertiser_shop_id, code, status, cohort_id) values ($1, $2, $3, 'available', $4)`,
      [dU, adv, code, c.rows[0].id]);
  }
});
async function order() {
  const id = String(++seq);
  const pid = (await handleIngest(rpc, { storeType: 'shopify', shopDomain: HOST, orderIdentifier: id })).body.pid;
  await pool.query(`insert into t_host_order (shop_id, order_id, order_public_id, total_price, currency, order_created_at)
                    values ($1, $2, $3, 900, 'INR', now())`, [H, id, pid]);
  return pid;
}
const claim = (pid, dealId, email = 'reviewer@example.com') =>
  handleClaim(rpc, { pid, dealId, email, name: 'R', consent: true, consentVersion: h.CONSENT_VERSION });
const reveal = (pid, email = 'reviewer@example.com') => handleClaim(rpc, { pid, email, reveal: true });
const setAlloc = (sql) => pool.query(`update t_coupon_allocation set ${sql}`);
const noCode = (r, code) => assert.ok(!JSON.stringify(r.body).includes(code), 'the old code is nowhere in the answer');

test('App Review case: used coupon, new order, same email: already_used, no old code, other offers still open', async () => {
  const first = await claim(await order(), dU);
  assert.equal(first.status, 200);
  await setAlloc(`status = 'redeemed'`);
  const p2 = await order();
  const again = await claim(p2, dU);
  assert.equal(again.status, 409);
  assert.equal(again.body.error, 'already_used');
  noCode(again, first.body.code);
  assert.equal((await claim(p2, dOther)).status, 200, 'the order can still take another offer');
  const fresh = await claim(await order(), dU, 'new@example.com');
  assert.equal(fresh.status, 200, 'another email gets its own new code');
  assert.notEqual(fresh.body.code, first.body.code);
});

test('unused coupon: the same email still gets its code back', async () => {
  const first = await claim(await order(), dU);
  const again = await claim(await order(), dU);
  assert.equal(again.body.error, 'already_have');
  assert.equal(again.body.claimed.code, first.body.code);
});

test('refunded after use (reversed): still never handed out again', async () => {
  const first = await claim(await order(), dU);
  await setAlloc(`status = 'reversed'`);
  const again = await claim(await order(), dU);
  assert.equal(again.body.error, 'already_used');
  noCode(again, first.body.code);
});

test('past its use-by date: already_expired, no code', async () => {
  const first = await claim(await order(), dU);
  await setAlloc(`expires_at = now() - interval '1 hour'`);
  const again = await claim(await order(), dU);
  assert.equal(again.body.error, 'already_expired');
  noCode(again, first.body.code);
});

test('same order: retry gives already_claimed without a code, and "show my coupon" explains why', async () => {
  const pid = await order();
  const first = await claim(pid, dU);
  assert.equal((await reveal(pid)).body.code, first.body.code, 'before use the code is shown');
  await setAlloc(`status = 'redeemed'`);
  for (const deal of [dU, dOther]) {
    const retry = await claim(pid, deal);
    assert.equal(retry.body.error, 'already_claimed');
    noCode(retry, first.body.code);
  }
  const shown = await reveal(pid);
  assert.equal(shown.status, 409);
  assert.equal(shown.body.error, 'already_used');
  noCode(shown, first.body.code);
  assert.equal((await reveal(pid, 'stranger@example.com')).status, 404, 'a wrong email learns nothing');
});

test('shared code: works more than once, so it is still given back after use', async () => {
  await claim(await order(), dS);
  await setAlloc(`status = 'redeemed'`);
  const again = await claim(await order(), dS);
  assert.equal(again.body.error, 'already_have');
  assert.equal(again.body.claimed.code, 'SHARED10');
});

test('fn_coupon_spent is service_role only', async () => {
  const { rows } = await pool.query(`select has_function_privilege('anon', 'public.fn_coupon_spent(text,bigint,timestamptz)', 'execute') a,
    has_function_privilege('authenticated', 'public.fn_coupon_spent(text,bigint,timestamptz)', 'execute') b`);
  assert.deepEqual(rows[0], { a: false, b: false });
});
