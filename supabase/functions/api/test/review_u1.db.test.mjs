// Independent review tests for Shoperks v2 Update 1 (docs/v2/review/REVIEW_U1.md), moved into the api
// suite after the fixes (migration 012 and the api/admin changes). Local Postgres only (same server as
// the rest of the api suite, rebuilt by setupDb).
//
// Naming:
//   "BUG ..."    asserted the SAFE behaviour and failed before the fix. Now pass.
//   "FIXED ..."  was a "RISK" test that asserted the exposure; it now asserts the fixed behaviour.
//   "RISK ..."   residual exposure, accepted for Update 1 and documented (docs/v2/ROLLOUT_U1.md).
//   "OK ..."     a probe that came back clean.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { handleClaim, handleIngest, handleOffers, handlePx, publicId } from '../lib/handlers.ts';
import { hostBrandList } from '../lib/selection.ts';
import * as h from './helpers.mjs';

const HOST = 'review-host.myshopify.com';
let pool, rpc, H, A, B, dA, dB;
let seq = 5000;

before(async () => { const db = await h.setupDb(); pool = db.pool; rpc = db.rpc; });
after(async () => { await pool.end(); });

beforeEach(async () => {
  await h.reset(pool);
  await pool.query('truncate t_gdpr_request, t_api_rate restart identity');
  H = await h.shop(pool, HOST, { categories: ['beauty_skincare'], currency: 'INR' });
  A = await h.brand(pool, 'Alpha', { categories: ['fashion_apparel'] });   // not a competitor
  B = await h.brand(pool, 'Beta', { categories: ['beauty_skincare'] });    // competitor
  dA = await h.deal(pool, A); dB = await h.deal(pool, B);
});

async function ingest(o = {}) {
  const body = { storeType: 'shopify', shopDomain: o.shop ?? HOST, orderIdentifier: String(o.id ?? ++seq) };
  if (o.amount !== undefined) body.amount = o.amount;
  if (o.currency !== undefined) body.currency = o.currency;
  const r = await handleIngest(rpc, body);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.pid;
}
const offerIds = async (pid) => (await handleOffers(rpc, new URLSearchParams({ pid }))).body.offers.map((o) => o.dealId);
const brandsView = async (shopId) => hostBrandList(await rpc('fn_host_brand_context', { p_shop_id: shopId }));
const claim = (pid, dealId, email) => handleClaim(rpc, { pid, dealId, email, consent: true, consentVersion: '2026-12-01' });

describe('competitor safety', () => {
  test('OK baseline: competitor hidden, non-competitor shown', async () => {
    assert.deepEqual(await offerIds(await ingest()), [dA]);
  });

  test('OK category codes with other case or whitespace are rejected by the trigger', async () => {
    for (const bad of ['Beauty_Skincare', ' beauty_skincare', 'beauty_skincare ']) {
      await assert.rejects(pool.query('update t_partner_brand set categories = $1 where id = $2', [[bad], B]));
    }
  });

  test('BUG a NULL category element passes fn_check_categories and a competitor brand reaches buyers', async () => {
    // A brand whose categories array is {NULL} (one bad write: SQL moderation in U1, advertiser form in U2).
    let accepted = true;
    try {
      await pool.query(`update t_partner_brand set categories = array[null]::text[] where id = $1`, [B]);
    } catch { accepted = false; }
    if (accepted) {
      const shown = await offerIds(await ingest());
      assert.ok(!shown.includes(dB), `brand with categories {NULL} served to a skincare host: ${JSON.stringify(shown)}`);
    }
    assert.equal(accepted, false, 'trigger should reject NULL category elements');
  });

  test('BUG a host with categories {NULL} passes the trigger and sees same-category brands', async () => {
    let accepted = true;
    try {
      await pool.query(`update t_shop_install set categories = array[null]::text[] where id = $1`, [H]);
    } catch { accepted = false; }
    assert.equal(accepted, false, 'trigger should reject NULL category elements on hosts');
  });

  test('BUG /host/brands and /offers disagree when the order currency is unknown (px-only ingest)', async () => {
    // USD host, INR brand deal. The banner beacon (/px) ingests the order WITHOUT currency.
    await pool.query(`update t_shop_install set currency = 'USD' where id = $1`, [H]);
    await pool.query(`update t_partner_deal set currency = 'INR' where id = $1`, [dA]);
    const order = String(++seq);
    await handlePx(rpc, new URLSearchParams({ shop: HOST, order }));
    const pid = publicId('shopify', order, HOST);
    const buyerSees = (await offerIds(pid)).includes(dA);
    const row = (await brandsView(H)).find((b) => b.brandId === String(A));
    assert.equal(row.visible, buyerSees,
      `dashboard says visible=${row.visible} (${row.reason}), buyer /offers includes deal=${buyerSees}`);
  });
});

describe('claim abuse and data exposure (public api)', () => {
  test('RISK (residual until U2 order webhooks; bounded by the per-host daily cap, see review_fixes) distinct fake orders can each claim once', async () => {
    let ok = 0;
    for (let i = 0; i < 5; i++) {
      const pid = await ingest({ id: `999${i}` });            // no proof the order exists (U1 has no read_orders)
      const r = await claim(pid, dA, `bot${i}@example.com`);
      if (r.status === 200) ok++;
    }
    assert.equal(ok, 5);
    const { rows } = await pool.query('select allocated_count from t_partner_deal where id = $1', [dA]);
    assert.equal(Number(rows[0].allocated_count), 5);
  });

  test('FIXED a guessed pid no longer reveals another buyer\'s code (/offers, /claim and reveal)', async () => {
    const pid = await ingest({ id: '1001' });
    assert.equal((await claim(pid, dA, 'buyer@example.com')).status, 200);
    const guessed = publicId('shopify', '1001', HOST);         // attacker only knows the shop and an order number
    const r = await handleOffers(rpc, new URLSearchParams({ pid: guessed }));
    assert.equal(r.body.claimed?.dealId, dA, 'the portal still learns the order already claimed');
    assert.equal(r.body.claimed.code, undefined, 'no code from /offers');
    assert.doesNotMatch(JSON.stringify(r.body), /CODE\d/);
    const other = await claim(guessed, dA, 'attacker@example.com');
    assert.equal(other.status, 409);
    assert.equal(other.body.error, 'already_claimed');
    assert.equal(other.body.claimed.code, null, 'another email gets no code from /claim');
    const peek = await handleClaim(rpc, { pid: guessed, email: 'attacker@example.com', reveal: true });
    assert.equal(peek.status, 404);
    const mine = await handleClaim(rpc, { pid: guessed, email: 'Buyer@Example.com', reveal: true });
    assert.equal(mine.status, 200);
    assert.match(mine.body.code, /^CODE/);
  });

  test('FIXED repeat buyer: holding a deal from order 1 is "already_have" on order 2, which stays unclaimed', async () => {
    const p1 = await ingest(); const p2 = await ingest();
    const C = await h.brand(pool, 'Gamma', { categories: ['gifts'] }); const dC = await h.deal(pool, C);
    assert.equal((await claim(p1, dA, 'same@example.com')).status, 200);
    const again = await claim(p2, dA, 'same@example.com');
    assert.equal(again.status, 409);
    assert.equal(again.body.error, 'already_have');
    assert.match(again.body.claimed.code, /^CODE/, 'same contact gets their code back');
    // Order 2 has no claim, so its one claim can be another brand: one claim per order holds.
    assert.equal((await claim(p2, dC, 'same@example.com')).status, 200);
    const { rows } = await pool.query('select order_public_id, deal_id from t_coupon_allocation order by id');
    assert.deepEqual(rows.map((r) => [r.order_public_id, Number(r.deal_id)]), [[p1, dA], [p2, dC]]);
  });

  test('RISK (accepted, onboarding hint only) unauthenticated /px?preview=1 marks an installed shop\'s block as placed', async () => {
    await handlePx(rpc, new URLSearchParams({ shop: HOST, preview: '1' }));
    const { rows } = await pool.query('select block_seen_at from t_shop_install where id = $1', [H]);
    assert.ok(rows[0].block_seen_at);
  });

  test('FIXED /px and /ingest store nothing for domains that never installed Shoperks', async () => {
    for (let i = 0; i < 3; i++) await handlePx(rpc, new URLSearchParams({ shop: `random${i}.example.com`, order: `${i + 1}` }));
    for (let i = 0; i < 3; i++) {
      const r = await handleIngest(rpc, { storeType: 'shopify', shopDomain: `random${i}.example.com`, orderIdentifier: `9${i}` });
      assert.equal(r.status, 201, 'same answer as for a real host (no probing)');
    }
    const { rows } = await pool.query(`select count(*)::int n from t_order_ingest_log where store_identifier like 'random%'`);
    assert.equal(rows[0].n, 0);
    const ev = await pool.query(`select count(*)::int n from t_event_log where host_shop_id is null`);
    assert.equal(ev.rows[0].n, 0, 'no orphan impressions');
  });
});

describe('rollout and v1 compatibility', () => {
  // The banner side of this is fixed (strict opt-in metafield, see admin_host.test.ts and the extension
  // tests): a host with no category never gets {"enabled":true}. The portal answer stays the same.
  test('OK existing v1 installs (no categories) get host_no_category from /offers (banner hidden, H1)', async () => {
    await pool.query(`update t_shop_install set categories = '{}' where id = $1`, [H]);
    const r = await handleOffers(rpc, new URLSearchParams({ pid: await ingest() }));
    assert.equal(r.body.reason, 'host_no_category');
    assert.deepEqual(r.body.offers, []);
  });

  test('RISK (rollout window, see ROLLOUT_U1.md) after migration 003 the live v1 claim path errors on a 2nd claim for the same order', async () => {
    const pid = await ingest();
    const call = (deal, hash) => pool.query(`select * from fn_allocate_coupon($1, $2, $3, $4, '')`, [deal, pid, hash, `${hash}@x.io`]);
    await call(dA, 'h1');
    await assert.rejects(call(dB, 'h2'), /uq_alloc_one_per_order|duplicate key/);   // v1 api turns this into a 500
  });
});

describe('privacy', () => {
  test('BUG shop/redact leaves buyer emails of claims made through the v1 path (host_shop_id is null)', async () => {
    const pid = await ingest();
    await pool.query(`select * from fn_allocate_coupon($1, $2, 'hv1', 'v1buyer@example.com', 'V1 Buyer')`, [dA, pid]);
    await rpc('fn_shop_redact', { p_shop_domain: HOST });
    const { rows } = await pool.query(`select contact_email from t_coupon_allocation where order_public_id = $1`, [pid]);
    assert.equal(rows[0].contact_email, null, 'buyer email of this store\'s order survived shop/redact');
  });

  test('BUG customers/redact is not scoped to the requesting shop (redacts claims on other stores too)', async () => {
    const OTHER = 'other-host.myshopify.com';
    await h.shop(pool, OTHER, { categories: ['gifts'] });
    const pOther = await ingest({ shop: OTHER });
    assert.equal((await claim(pOther, dA, 'person@example.com')).status, 200);
    await rpc('fn_customer_redact', { p_shop_domain: HOST, p_email: 'person@example.com', p_contact_hash: '' });
    const { rows } = await pool.query(`select contact_email from t_coupon_allocation where order_public_id = $1`, [pOther]);
    assert.equal(rows[0].contact_email, 'person@example.com', 'a redact request from one shop erased a claim on another shop');
  });
});
