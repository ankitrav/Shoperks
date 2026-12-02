// WP18: POST /claim v2 (migration 017 fn_claim_offer_v2 / fn_claim_reveal_v2), shop links, shop_click, link arm.
// Local Postgres only. U1 claim rules (one claim per order, reveal budget, rate limits, host cap) keep their own
// tests (offers, review_u1, review_fixes), which now run through this same v2 handler.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, describe, test } from 'node:test';
import { handleClaim, handleIngest, handleTrack, ORDER_RETRY_AFTER } from '../lib/handlers.ts';
import * as h from './helpers.mjs';

const LOCK = JSON.parse(readFileSync(new URL('../../../../docs/v2/compliance/legal-docs.lock.json', import.meta.url), 'utf8'));
const lockHash = (doc) => LOCK.docs.find((d) => d.doc === doc && d.version === h.CONSENT_VERSION).sha256;
const HOST = 'v2-host.myshopify.com';
let pool, rpc, H, A, dA, ADV, U, dU;
let seq = 9100;

before(async () => { const db = await h.setupDb(); pool = db.pool; rpc = db.rpc; });
after(async () => { await pool.end(); });
beforeEach(async () => {
  await h.reset(pool);
  await pool.query('truncate t_api_rate, t_email_suppression restart identity cascade');
  await pool.query(`update t_feature_flag set enabled = true where key = 'auto_apply_links'`);
  H = await h.shop(pool, HOST, { categories: ['beauty_skincare'], currency: 'INR' });
  await h.verifyHost(pool, H); // WP17: unique-code offers need read_orders on the host (else host_unverifiable)
  A = await h.brand(pool, 'Alpha', { categories: ['fashion_apparel'], website: 'https://alpha.example.com/?ref=sp' });
  dA = await h.deal(pool, A, { code: 'ALPHA10' });
  ADV = await h.shop(pool, 'uniq-adv.myshopify.com', { categories: ['gifts'] });
  await pool.query(`update t_shop_install set primary_domain = 'uniq.example.com' where id = $1`, [ADV]);
  U = await h.brand(pool, 'Uniq', { categories: ['gifts'], shopId: ADV, website: 'https://uniq.example.com' });
  dU = await h.deal(pool, U, { codeMode: 'unique' });
});

async function order() {
  const id = String(++seq);
  const pid = (await handleIngest(rpc, { storeType: 'shopify', shopDomain: HOST, orderIdentifier: id })).body.pid;
  return { id, pid };
}
async function verify(o) {
  await pool.query(`insert into t_host_order (shop_id, order_id, order_public_id, total_price, currency, order_created_at)
                    values ($1, $2, $3, 900, 'INR', now()) on conflict do nothing`, [H, o.id, o.pid]);
}
async function cohort(dealId, { expiresInDays = 25, closed = false } = {}) {
  const r = await pool.query(
    `insert into t_discount_cohort (deal_id, cohort_no, serve_from, serve_until, code_expires_at, status)
     values ($1, coalesce((select max(cohort_no) + 1 from t_discount_cohort where deal_id = $1), 1),
             now() - interval '2 days' - ($3 || ' days')::interval, now() + interval '5 days' - ($3 || ' days')::interval,
             now() + ($2 || ' days')::interval, 'live') returning id`,
    [dealId, expiresInDays, closed ? 8 : 0]);
  return Number(r.rows[0].id);
}
async function codes(dealId, cohortId, list) {
  for (const c of list) {
    await pool.query(`insert into t_issued_code (deal_id, advertiser_shop_id, code, status, cohort_id) values ($1, $2, $3, 'available', $4)`,
      [dealId, ADV, c, cohortId]);
  }
}
async function serve(pid, dealIds, arms = null) {
  return await rpc('fn_record_serves_v2', { p_pid: pid, p_host_shop_id: H, p_deal_ids: dealIds, p_arms: arms });
}
const body = (pid, dealId, o = {}) => ({ pid, dealId, email: o.email ?? 'buyer@example.com', name: 'B', consent: true,
  consentVersion: h.CONSENT_VERSION, ...o.extra });
const alloc = async (pid) => (await pool.query('select * from t_coupon_allocation where order_public_id = $1', [pid])).rows;

describe('consent v2', () => {
  test('claim consent version and SHA-256 are stored; reminder is off unless asked', async () => {
    const o = await order();
    const r = await handleClaim(rpc, body(o.pid, dA));
    assert.equal(r.status, 200);
    const [a] = await alloc(o.pid);
    assert.equal(a.consent_version, h.CONSENT_VERSION);
    assert.equal(a.consent_sha256, lockHash('buyer_claim_consent'));
    assert.equal(a.reminder_consent, false);
    assert.equal(a.reminder_consent_version, null);
    assert.equal(a.reminder_consent_sha256, null);
  });

  test('reminder consent stores its own version and hash', async () => {
    const o = await order();
    await handleClaim(rpc, body(o.pid, dA, { extra: { reminder: true, reminderVersion: h.CONSENT_VERSION } }));
    const [a] = await alloc(o.pid);
    assert.equal(a.reminder_consent, true);
    assert.equal(a.reminder_consent_version, h.CONSENT_VERSION);
    assert.equal(a.reminder_consent_sha256, lockHash('buyer_reminder_consent'));
  });

  test('unknown, malformed or missing versions are refused and nothing is stored', async () => {
    const o = await order();
    const cases = [
      [{ consentVersion: '2025-01-01' }, 400],
      [{ consentVersion: 'v1' }, 400],
      [{ consentVersion: undefined }, 400],
      [{ reminder: true }, 400],
      [{ reminder: true, reminderVersion: '2020-01-01' }, 400],
      [{ reminder: 'yes', reminderVersion: h.CONSENT_VERSION }, 400],
    ];
    for (const [extra, status] of cases) {
      const r = await handleClaim(rpc, { ...body(o.pid, dA), ...extra });
      assert.equal(r.status, status, JSON.stringify(extra));
      assert.match(r.body.error, /consent_version_unknown|invalid reminder/);
    }
    assert.equal((await alloc(o.pid)).length, 0);
    assert.equal((await handleClaim(rpc, { ...body(o.pid, dA), consent: false })).body.error, 'consent is required');
  });
});

describe('answer: expiry and shop link', () => {
  test('shared deal: expiresAt = valid_till, plain link with the serve token (copy)', async () => {
    const o = await order();
    const [s] = await serve(o.pid, [dA]);
    assert.match(s.ref_token, /^[0-9a-f]{16}$/);
    const r = await handleClaim(rpc, body(o.pid, dA));
    assert.equal(r.body.code, 'ALPHA10');
    assert.equal(r.body.linkMode, 'copy');
    assert.equal(r.body.shopUrl, `https://alpha.example.com/?ref=sp&sp=${s.ref_token}`);
    const vt = (await pool.query('select valid_till from t_partner_deal where id = $1', [dA])).rows[0].valid_till;
    assert.equal(r.body.expiresAt, vt.toISOString());
    assert.equal((await alloc(o.pid))[0].ref_token, s.ref_token);
  });

  test('advertiser brand whose probe passed: auto-apply link with code and token; force-copy and flag off fall back', async () => {
    await pool.query(`update t_partner_brand set discount_link_mode = 'auto', discount_link_host = 'uniq.example.com' where id = $1`, [U]);
    const c = await cohort(dU, { expiresInDays: 26 });
    await codes(dU, c, ['SPK-AAA1', 'SPK-AAA2', 'SPK-AAA3']);
    const o = await order(); await verify(o);
    const [s] = await serve(o.pid, [dU]);
    const r = await handleClaim(rpc, body(o.pid, dU));
    assert.equal(r.status, 200);
    assert.equal(r.body.linkMode, 'auto');
    assert.equal(r.body.shopUrl, `https://uniq.example.com/discount/${r.body.code}?redirect=%2F%3Fsp%3D${s.ref_token}`);
    const exp = (await pool.query('select code_expires_at from t_discount_cohort where id = $1', [c])).rows[0].code_expires_at;
    assert.equal(r.body.expiresAt, exp.toISOString(), 'buyer expiry is the cohort end');

    await pool.query(`update t_partner_brand set discount_link_force_copy = true where id = $1`, [U]);
    const again = await handleClaim(rpc, body(o.pid, dU));
    assert.equal(again.body.linkMode, 'copy');
    assert.equal(again.body.shopUrl, `https://uniq.example.com/?sp=${s.ref_token}`);
    await pool.query(`update t_partner_brand set discount_link_force_copy = false where id = $1`, [U]);
    await pool.query(`update t_feature_flag set enabled = false where key = 'auto_apply_links'`);
    assert.equal((await handleClaim(rpc, body(o.pid, dU))).body.linkMode, 'copy');
  });

  test('another email on a claimed order: no code, no expiry, no token, no auto link', async () => {
    await pool.query(`update t_partner_brand set discount_link_mode = 'auto', discount_link_host = 'uniq.example.com' where id = $1`, [U]);
    const c = await cohort(dU); await codes(dU, c, ['SPK-B1']);
    const o = await order(); await verify(o); await serve(o.pid, [dU]);
    await handleClaim(rpc, body(o.pid, dU));
    const r = await handleClaim(rpc, body(o.pid, dU, { email: 'other@example.com' }));
    assert.equal(r.status, 409);
    assert.equal(r.body.error, 'already_claimed');
    assert.equal(r.body.claimed.code, null);
    assert.equal(r.body.claimed.expiresAt, null);
    assert.equal(r.body.claimed.linkMode, 'copy');
    assert.equal(r.body.claimed.shopUrl, 'https://uniq.example.com/');
    assert.doesNotMatch(JSON.stringify(r.body), /SPK-B1|sp=/);
  });

  test('reveal v2 returns the code with expiry and link; a wrong email gets the same 404', async () => {
    const o = await order(); const [s] = await serve(o.pid, [dA]);
    await handleClaim(rpc, body(o.pid, dA));
    const r = await handleClaim(rpc, { pid: o.pid, email: 'BUYER@example.com', reveal: true });
    assert.equal(r.status, 200);
    assert.equal(r.body.code, 'ALPHA10');
    assert.ok(r.body.expiresAt);
    assert.equal(r.body.shopUrl, `https://alpha.example.com/?ref=sp&sp=${s.ref_token}`);
    const miss = await handleClaim(rpc, { pid: o.pid, email: 'x@example.com', reveal: true });
    assert.deepEqual([miss.status, miss.body.error], [404, 'no_matching_claim']);
  });
});

describe('verified orders for unique codes (closes review M5)', () => {
  test('fabricated or not yet confirmed order: 409 order_unverified with retryAfter, never a code, nothing stored', async () => {
    const c = await cohort(dU); await codes(dU, c, ['SPK-C1', 'SPK-C2']);
    const o = await order();
    for (let i = 0; i < 6; i++) {
      const r = await handleClaim(rpc, body(o.pid, dU));
      if (r.status === 429) break; // per-pid limit reached: still no code
      assert.deepEqual([r.status, r.body.error, r.body.retryAfter], [409, 'order_unverified', ORDER_RETRY_AFTER]);
    }
    assert.equal((await alloc(o.pid)).length, 0);
    assert.equal((await pool.query(`select count(*)::int n from t_issued_code where status = 'available'`)).rows[0].n, 2);
  });

  test('delayed webhook: the JIT hook confirms the order and the claim goes through; hook runs at most once a minute', async () => {
    const c = await cohort(dU); await codes(dU, c, ['SPK-D1', 'SPK-D2']);
    const o = await order();
    const calls = [];
    const miss = { jitVerify: async (x) => { calls.push(x); return false; } };
    assert.equal((await handleClaim(rpc, body(o.pid, dU), {}, miss)).body.error, 'order_unverified');
    assert.equal((await handleClaim(rpc, body(o.pid, dU), {}, miss)).body.error, 'order_unverified');
    assert.equal(calls.length, 1, 'rate key jit:<pid> 1 per 60 s');
    // amount and currency from the portal URL go to the hook: the H2 fail-safe compares them with the found order.
    assert.deepEqual(calls[0], { pid: o.pid, hostShopId: H, shop: HOST, orderId: o.id, amount: null, currency: 'INR' });
    await pool.query('truncate t_api_rate');
    const hit = { jitVerify: async () => { await verify(o); return true; } };
    const r = await handleClaim(rpc, body(o.pid, dU), {}, hit);
    assert.equal(r.status, 200);
    assert.equal(r.body.code, 'SPK-D1');
    await pool.query('truncate t_api_rate');
    const boom = { jitVerify: async () => { throw new Error('admin api down'); } };
    const o2 = await order();
    assert.equal((await handleClaim(rpc, body(o2.pid, dU), {}, boom)).body.error, 'order_unverified');
  });

  test('stale codes of a closed cohort are voided and never handed out', async () => {
    const old = await cohort(dU, { closed: true, expiresInDays: 18 });
    await codes(dU, old, ['OLD-1']);
    await pool.query(`update t_discount_cohort set status = 'closed' where id = $1`, [old]);
    const cur = await cohort(dU, { expiresInDays: 25 });
    await codes(dU, cur, ['NEW-1']);
    const o = await order(); await verify(o);
    const r = await handleClaim(rpc, body(o.pid, dU));
    assert.equal(r.body.code, 'NEW-1');
    assert.equal((await pool.query(`select status from t_issued_code where code = 'OLD-1'`)).rows[0].status, 'void');
  });
});

describe('lift test link arm and shop_click', () => {
  test('a link-arm serve cannot be claimed (409 not_available), even straight through SQL', async () => {
    // Another claimable offer exists (a link next to nothing else is released as a coupon, re-review R2).
    const B2 = await h.brand(pool, 'LinkPartner', { categories: ['pets'] });
    await h.deal(pool, B2, { currency: 'INR' });
    const o = await order();
    await serve(o.pid, [dA], ['link']);
    const r = await handleClaim(rpc, body(o.pid, dA));
    assert.deepEqual([r.status, r.body.error], [409, 'not_available']);
    assert.equal((await alloc(o.pid)).length, 0);
    const [row] = await rpc('fn_claim_offer_v2', { p_deal_id: dA, p_pid: o.pid, p_host_shop_id: H, p_contact_hash: 'h'.repeat(64),
      p_email: 'x@example.com', p_name: '', p_consent_version: h.CONSENT_VERSION, p_reminder: false, p_reminder_version: null,
      p_require_verified: true });
    assert.equal(row.status, 'not_available');
  });

  test('shop_click is stored with only the link kind; bad modes are refused', async () => {
    const o = await order();
    const ok = await handleTrack(rpc, { event: 'shop_click', pid: o.pid, dealId: dA, brandId: A, metadata: { mode: 'auto', url: 'https://x' } });
    assert.equal(ok.status, 201);
    const { rows } = await pool.query(`select metadata, deal_id from t_event_log where event_type = 'shop_click'`);
    assert.deepEqual(rows[0].metadata, { mode: 'auto' });
    for (const metadata of [{ mode: 'evil' }, {}, null]) {
      assert.equal((await handleTrack(rpc, { event: 'shop_click', pid: o.pid, dealId: dA, metadata })).status, 400);
    }
    assert.equal((await handleTrack(rpc, { event: 'shop_click', dealId: dA, metadata: { mode: 'link' } })).status, 400, 'pid needed');
  });
});

test('functions are service_role only', async () => {
  const c = await pool.connect();
  try {
    for (const role of ['anon', 'authenticated']) {
      await c.query(`set role ${role}`);
      for (const f of ['fn_claim_reveal_v2(\'p\', \'h\')', 'fn_brand_link(1)', 'fn_link_probe_targets(1, null)', "fn_link_probe_set(1, 'auto', 'x.com')"]) {
        await assert.rejects(c.query(`select * from public.${f}`), /permission denied/, `${role} ${f}`);
      }
      await c.query('reset role');
    }
  } finally { await c.query('reset role'); c.release(); }
});
