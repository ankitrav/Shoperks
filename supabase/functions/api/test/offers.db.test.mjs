// SCOPE 7.1 test cases 1..16 against a seeded local Postgres, through the real handlers
// (handleIngest -> fn_api_ingest, handleOffers -> fn_offer_context + selection + fn_record_serves_v2,
// handleClaim -> fn_claim_offer).
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { handleClaim, handleIngest, handleOffers } from '../lib/handlers.ts';
import * as h from './helpers.mjs';

const HOST = 'host-h.myshopify.com';
let db, pool, rpc;
let H, A, B, C, D, dA, dB, dC, dD;

before(async () => { db = await h.setupDb(); pool = db.pool; rpc = db.rpc; });
after(async () => { await pool.end(); });

let orderSeq = 1000;
async function order(o = {}) {
  const body = { storeType: 'shopify', shopDomain: o.shop ?? HOST, orderIdentifier: String(o.id ?? ++orderSeq) };
  if (o.amount !== undefined) body.amount = o.amount;
  if (o.currency !== undefined) body.currency = o.currency;
  const r = await handleIngest(rpc, body);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.pid;
}
async function offers(pid) {
  const r = await handleOffers(rpc, new URLSearchParams({ pid }));
  assert.equal(r.status, 200);
  return r.body;
}
const ids = (body) => body.offers.map((o) => o.dealId);

beforeEach(async () => {
  await h.reset(pool);
  H = await h.shop(pool, HOST, { categories: ['beauty_skincare'] });
  A = await h.brand(pool, 'Alpha', { categories: ['fashion_apparel'] });
  B = await h.brand(pool, 'Beta', { categories: ['beauty_skincare'] });
  C = await h.brand(pool, 'Gamma', { categories: ['beauty_makeup', 'gifts'] });
  D = await h.brand(pool, 'Delta', { categories: [] });
  dA = await h.deal(pool, A); dB = await h.deal(pool, B); dC = await h.deal(pool, C); dD = await h.deal(pool, D);
});

describe('SCOPE 7.1 offer selection', () => {
  test('1. defaults: A and C; B hidden (same category), D hidden (uncategorised)', async () => {
    const r = await offers(await order());
    assert.deepEqual(new Set(ids(r)), new Set([dA, dC]));
    assert.equal(r.reason, undefined);
  });

  test('2. allow_same_category: A, C, then B last even with the highest score', async () => {
    await h.settings(pool, H, { allowSameCategory: true });
    await h.stats(pool, dB, B, { serves: 1000, claims: 400 });
    await h.stats(pool, dA, A, { serves: 1000, claims: 5 });
    await h.stats(pool, dC, C, { serves: 1000, claims: 5 });
    for (let i = 0; i < 5; i++) {
      const r = ids(await offers(await order()));
      assert.equal(r.length, 3);
      assert.deepEqual(new Set(r.slice(0, 2)), new Set([dA, dC]));
      assert.equal(r[2], dB);
    }
  });

  test('3. host blocks brand C: returns A', async () => {
    await h.rule(pool, H, C, 'block');
    assert.deepEqual(ids(await offers(await order())), [dA]);
  });

  test('4. host blocks category gifts: C hidden (any overlap blocks)', async () => {
    await h.blockCategory(pool, H, 'gifts');
    assert.deepEqual(ids(await offers(await order())), [dA]);
  });

  test('5. approval_mode manual, allow only C: returns C', async () => {
    await h.settings(pool, H, { approvalMode: 'manual' });
    await h.rule(pool, H, C, 'allow');
    assert.deepEqual(ids(await offers(await order())), [dC]);
  });

  test('6. offers_enabled=false: [] with reason host_disabled', async () => {
    await h.settings(pool, H, { offersEnabled: false });
    const r = await offers(await order());
    assert.deepEqual(r.offers, []);
    assert.equal(r.reason, 'host_disabled');
    const serves = await pool.query('select count(*)::int n from t_offer_serve');
    assert.equal(serves.rows[0].n, 0);
  });

  test('7. pid of a shop not installed: [] with reason host_unknown', async () => {
    const stranger = await order({ shop: 'never-installed.myshopify.com' });
    let r = await offers(stranger);
    assert.deepEqual(r.offers, []);
    assert.equal(r.reason, 'host_unknown');
    // ingest no longer creates host rows for arbitrary domains
    const n = await pool.query(`select count(*)::int n from t_shop_install where shop_domain = 'never-installed.myshopify.com'`);
    assert.equal(n.rows[0].n, 0);
    // uninstalled host
    await h.shop(pool, 'gone.myshopify.com', { categories: ['pets'], uninstalledAt: new Date() });
    r = await offers(await order({ shop: 'gone.myshopify.com' }));
    assert.equal(r.reason, 'host_unknown');
    // unknown pid
    r = await offers('bm9wZQ');
    assert.equal(r.reason, 'host_unknown');
  });

  test('8. max_allocations reached or unique pool empty: excluded', async () => {
    await pool.query('update t_partner_deal set allocated_count = max_allocations where id = $1', [dA]);
    await pool.query(`update t_partner_deal set code_mode = 'unique' where id = $1`, [dC]);
    await h.verifyHost(pool, H); // U2: unique codes only on hosts that can verify orders (case 27)
    let r = await offers(await order());
    assert.deepEqual(r.offers, []);
    assert.equal(r.reason, 'no_eligible');
    // one available code brings C back
    await h.uniqueCodes(pool, dC, H, ['GAMMA-SP00000001']);
    r = await offers(await order());
    assert.deepEqual(ids(r), [dC]);
  });

  // U2 (SCOPE_U2 4.4 step 4): the 3-day rule became 14 days, for every deal.
  test('9. deal valid_till in 13 days: excluded (15 days: shown)', async () => {
    await pool.query(`update t_partner_deal set valid_till = now() + interval '13 days' where id = $1`, [dA]);
    await pool.query(`update t_partner_deal set valid_till = now() + interval '15 days' where id = $1`, [dC]);
    assert.deepEqual(ids(await offers(await order())), [dC]);
  });

  test('10. 499 INR order vs min 500 INR: excluded; USD order: currency mismatch regardless of amount', async () => {
    await pool.query(`update t_partner_deal set min_order_amount = 500, currency = 'INR' where id = $1`, [dA]);
    assert.deepEqual(ids(await offers(await order({ amount: 499, currency: 'INR' }))), [dC]);
    assert.deepEqual(new Set(ids(await offers(await order({ amount: 500, currency: 'INR' })))), new Set([dA, dC]));
    assert.deepEqual(ids(await offers(await order({ amount: 100000, currency: 'USD' }))), [dC]);
    // advertiser currency can also come from the advertiser shop
    const adv = await h.shop(pool, 'gamma-store.myshopify.com', { categories: ['beauty_makeup'], currency: 'USD' });
    await pool.query('update t_partner_brand set shop_id = $1 where id = $2', [adv, C]);
    assert.deepEqual(ids(await offers(await order({ amount: 900, currency: 'INR' }))), [dA]);
  });

  test('11. host is also advertiser brand A: A never shown on its own store', async () => {
    await pool.query('update t_partner_brand set shop_id = $1 where id = $2', [H, A]);
    assert.deepEqual(ids(await offers(await order())), [dC]);
    // legacy v1 link by store_identifier also counts as own brand
    await pool.query('update t_partner_brand set shop_id = null, store_identifier = $1 where id = $2', [HOST, A]);
    assert.deepEqual(ids(await offers(await order())), [dC]);
  });

  test('12. two deals from brand A: only the higher-scoring one is shown', async () => {
    const dA2 = await h.deal(pool, A, { title: 'Alpha strong' });
    await h.stats(pool, dA, A, { serves: 1000, claims: 10 });
    await h.stats(pool, dA2, A, { serves: 1000, claims: 300 });
    for (let i = 0; i < 5; i++) {
      const r = ids(await offers(await order()));
      assert.ok(r.includes(dA2) && !r.includes(dA), JSON.stringify(r));
      assert.equal(r.length, 2);
    }
  });

  test('13. same pid twice: identical order and identical serve rows', async () => {
    const pid = await order();
    const r1 = await offers(pid);
    const s1 = (await pool.query('select deal_id, position, served_at from t_offer_serve where order_public_id = $1 order by deal_id', [pid])).rows;
    const r2 = await offers(pid);
    const s2 = (await pool.query('select deal_id, position, served_at from t_offer_serve where order_public_id = $1 order by deal_id', [pid])).rows;
    assert.deepEqual(r2, r1);
    assert.deepEqual(s2, s1);
    assert.equal(s1.length, 2);
    assert.deepEqual(s1.map((s) => Number(s.deal_id)).sort(), [dA, dC].sort());
    const pos = Object.fromEntries(s1.map((s) => [Number(s.deal_id), s.position]));
    assert.deepEqual(ids(r1).map((id) => pos[id]), [1, 2]);
  });

  // Pure rotation check, so targeting is off here: with the seeded affinity table C (beauty_makeup, w=2 for a
  // beauty_skincare host) would always beat A (no row). Rotation with targeting on: affinity.db.test.mjs.
  test('14. identical stats: order flips across pids, stable per pid', async () => {
    await h.flag(pool, 'targeting_affinity', false);
    await h.stats(pool, dA, A, { serves: 500, claims: 25 });
    await h.stats(pool, dC, C, { serves: 500, claims: 25 });
    const seen = new Set();
    for (let i = 0; i < 30; i++) {
      const pid = await order();
      const first = ids(await offers(pid)).join(',');
      assert.equal(ids(await offers(pid)).join(','), first);
      seen.add(first);
    }
    assert.deepEqual(seen, new Set([`${dA},${dC}`, `${dC},${dA}`]));
  });

  test('15. new deal (0 serves) ranks above a mature deal at 2% claim rate', async () => {
    await h.stats(pool, dC, C, { serves: 1000, claims: 20 });
    for (let i = 0; i < 20; i++) assert.deepEqual(ids(await offers(await order())), [dA, dC]);
  });

  // Review M5 changed case 16: /offers says the order already claimed (and which offer) but never carries
  // the code, because the pid is guessable. The same contact gets the code back through /claim.
  test('16. order already claimed: response includes claimed (no code); same contact gets the same code', async () => {
    const pid = await order();
    const c = await handleClaim(rpc, { dealId: dC, pid, email: 'Buyer@Example.com', name: 'B', consent: true, consentVersion: '2026-12-01' });
    assert.equal(c.status, 200, JSON.stringify(c.body));
    assert.ok(c.body.code);
    const r = await offers(pid);
    assert.equal(r.claimed.dealId, dC);
    assert.equal(r.claimed.code, undefined);
    assert.equal(r.claimed.brand.name, 'Gamma');
    // second claim on another deal by another email: 409 already_claimed WITHOUT the code
    const c2 = await handleClaim(rpc, { dealId: dA, pid, email: 'other@example.com', consent: true, consentVersion: '2026-12-01' });
    assert.equal(c2.status, 409);
    assert.equal(c2.body.error, 'already_claimed');
    assert.equal(c2.body.claimed.code, null);
    // same contact, another deal: 409 already_claimed with their code
    const c2b = await handleClaim(rpc, { dealId: dA, pid, email: 'buyer@example.com', consent: true, consentVersion: '2026-12-01' });
    assert.equal(c2b.status, 409);
    assert.equal(c2b.body.claimed.code, c.body.code);
    // retry of the same claim: same code, no second allocation
    const c3 = await handleClaim(rpc, { dealId: dC, pid, email: 'buyer@example.com', consent: true, consentVersion: '2026-12-01' });
    assert.equal(c3.status, 200);
    assert.equal(c3.body.code, c.body.code);
    const n = await pool.query('select count(*)::int n, max(host_shop_id) host from t_coupon_allocation where order_public_id = $1', [pid]);
    assert.equal(n.rows[0].n, 1);
    assert.equal(Number(n.rows[0].host), H);
  });
});

describe('claim rules (7.2)', () => {
  test('pid required, consent required', async () => {
    assert.equal((await handleClaim(rpc, { dealId: dA, email: 'a@b.co', consent: true, consentVersion: '2026-12-01' })).body.error, 'pid_required');
    const pid = await order();
    assert.equal((await handleClaim(rpc, { dealId: dA, pid, email: 'a@b.co' })).status, 400);
  });
  test('deal not eligible for this host (same category) -> 409 not_available', async () => {
    const r = await handleClaim(rpc, { dealId: dB, pid: await order(), email: 'a@b.co', consent: true, consentVersion: '2026-12-01' });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, 'not_available');
  });
  test('host disabled -> 409; unknown host -> 404 deal_not_available', async () => {
    await h.settings(pool, H, { offersEnabled: false });
    assert.equal((await handleClaim(rpc, { dealId: dA, pid: await order(), email: 'a@b.co', consent: true, consentVersion: '2026-12-01' })).status, 409);
    const r = await handleClaim(rpc, { dealId: dA, pid: await order({ shop: 'x-unknown.myshopify.com' }), email: 'a@b.co', consent: true, consentVersion: '2026-12-01' });
    assert.equal(r.status, 404);
    assert.equal(r.body.error, 'deal_not_available');
  });
  test('last unit: retry after sell-out still returns the same code', async () => {
    await pool.query('update t_partner_deal set max_allocations = 1 where id = $1', [dA]);
    const pid = await order();
    const c1 = await handleClaim(rpc, { dealId: dA, pid, email: 'a@b.co', consent: true, consentVersion: '2026-12-01' });
    assert.equal(c1.status, 200);
    const c2 = await handleClaim(rpc, { dealId: dA, pid, email: 'a@b.co', consent: true, consentVersion: '2026-12-01' });
    assert.equal(c2.status, 200);
    assert.equal(c2.body.code, c1.body.code);
  });
  test('claim stamps host attribution on the coupon_allocated event', async () => {
    const pid = await order();
    await handleClaim(rpc, { dealId: dA, pid, email: 'a@b.co', consent: true, consentVersion: '2026-12-01' });
    const e = await pool.query(`select host_shop_id from t_event_log where event_type = 'coupon_allocated' and order_public_id = $1`, [pid]);
    assert.equal(Number(e.rows[0].host_shop_id), H);
  });
});

describe('host without categories', () => {
  test('host with no categories: [] with reason host_no_category, no serves, claim refused', async () => {
    await pool.query(`update t_shop_install set categories = '{}' where id = $1`, [H]);
    const pid = await order();
    const r = await offers(pid);
    assert.deepEqual(r.offers, []);
    assert.equal(r.reason, 'host_no_category');
    assert.equal((await pool.query('select count(*)::int n from t_offer_serve')).rows[0].n, 0);
    const c = await handleClaim(rpc, { dealId: dA, pid, email: 'a@b.co', consent: true, consentVersion: '2026-12-01' });
    assert.equal(c.status, 409);
    assert.equal(c.body.error, 'not_available');
  });
});

describe('demo and moderation guards', () => {
  test('demo brand only on dev stores; pending brand never', async () => {
    await pool.query('update t_partner_brand set is_demo = true where id = $1', [A]);
    await pool.query(`update t_partner_brand set review_status = 'pending' where id = $1`, [C]);
    const r = await offers(await order());
    assert.deepEqual(r.offers, []);
  });
  test('advertiser uninstalled: its offers stop', async () => {
    const adv = await h.shop(pool, 'alpha-store.myshopify.com', { categories: ['fashion_apparel'], uninstalledAt: new Date() });
    await pool.query('update t_partner_brand set shop_id = $1 where id = $2', [adv, A]);
    assert.deepEqual(ids(await offers(await order())), [dC]);
  });
  test('max_offers caps the list', async () => {
    await h.settings(pool, H, { maxOffers: 1 });
    assert.equal(ids(await offers(await order())).length, 1);
  });
});
