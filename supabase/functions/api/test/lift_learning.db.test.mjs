// WP20 (consent-gated redemption term) and WP21 (coupon lift test) against a local Postgres built from the final
// migrations, through the real handlers (handleIngest -> handleOffers / handleClaim), the real consent path
// (fn_advertiser_consent_set, what PUT /api/admin/advertiser/consent runs) and the real report route
// (admin/lift.ts liftRoute -> fn_advertiser_lift -> fn_lift_counts). Never touches Supabase.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { handleClaim, handleIngest, handleOffers, loadContext } from '../lib/handlers.ts';
import { assignArm, selectOffers, targetingFrom } from '../lib/selection.ts';
import { liftRoute } from '../../admin/lift.ts';
import * as h from './helpers.mjs';

const HOST = 'host-lift.myshopify.com';
const V = '2026-12-01'; // docs/v2/compliance/t_legal_doc.sql (loaded by setupDb)
let pool, rpc;
let H, SA, SB, A, B, dA, dB;

before(async () => { ({ pool, rpc } = await h.setupDb()); });
after(async () => { await pool.end(); });

let seq = 9000;
async function order() {
  const id = String(++seq);
  const r = await handleIngest(rpc, { storeType: 'shopify', shopDomain: HOST, orderIdentifier: id });
  assert.equal(r.status, 201);
  return r.body.pid;
}
async function offers(pid) {
  const r = await handleOffers(rpc, new URLSearchParams({ pid }));
  assert.equal(r.status, 200);
  return r.body;
}
const ids = (b) => b.offers.map((o) => o.dealId);
async function metrics(dealId, brandId, m) {
  await pool.query(
    `insert into t_daily_metrics (day, host_shop_id, brand_id, deal_id, serves, claims, redemptions)
     values ((now() at time zone 'utc')::date - 1, 999999, $1, $2, $3, $4, $5)
     on conflict do nothing`, [brandId, dealId, m.serves ?? 0, m.claims ?? 0, m.redemptions ?? 0]);
}
async function setMetrics(dealId, brandId, m) {
  await pool.query('delete from t_daily_metrics where deal_id = $1', [dealId]);
  await metrics(dealId, brandId, m);
}
const consent = (shop, on) => rpc('fn_advertiser_consent_set', { p_shop_id: shop, p_user: '42', p_learning: on, p_version: on ? V : null });
const claimBody = (pid, dealId) => ({ pid, dealId, email: `b${pid.slice(-6)}@example.com`, name: 'B', consent: true, consentVersion: h.CONSENT_VERSION });

beforeEach(async () => {
  await h.reset(pool);
  await pool.query('delete from t_category_affinity'); // pure ranking: no affinity boost for either brand
  H = await h.shop(pool, HOST, { categories: ['fashion_apparel'] });
  SA = await h.shop(pool, 'adv-a.myshopify.com', { categories: ['footwear'] });
  SB = await h.shop(pool, 'adv-b.myshopify.com', { categories: ['kitchen_dining'] });
  for (const s of [SA, SB]) {
    await pool.query('update t_shop_install set is_advertiser = true, advertiser_enabled_at = now() where id = $1', [s]);
    await rpc('fn_legal_accept', { p_shop_id: s, p_doc: 'advertiser_terms', p_version: V, p_user: '42' });
  }
  A = await h.brand(pool, 'Alpha', { categories: ['footwear'], shopId: SA, storeIdentifier: 'adv-a.myshopify.com', website: 'https://alpha.example' });
  B = await h.brand(pool, 'Beta', { categories: ['kitchen_dining'], shopId: SB, storeIdentifier: 'adv-b.myshopify.com', website: 'https://beta.example/?utm=x' });
  dA = await h.deal(pool, A, { currency: 'INR' });
  dB = await h.deal(pool, B, { currency: 'INR' });
});

// ------------------------------------------------------------------------------------------- WP20

describe('WP20 consent-gated redemption term', () => {
  beforeEach(async () => {
    // identical claim stats (no exploration floor); A's own offer redeems 100 of 100 claims, B's 0 of 100
    await metrics(dA, A, { serves: 1000, claims: 100, redemptions: 100 });
    await metrics(dB, B, { serves: 1000, claims: 100, redemptions: 0 });
  });

  test('learningConsent comes from each brand\'s OWN advertiser acceptance (fn_legal_active), never another shop\'s', async () => {
    const brandConsent = async () => {
      const c = await rpc('fn_host_context_u2', { p_host_id: H });
      return Object.fromEntries(c.candidates.map((x) => [x.brand.id, x.brand.learningConsent]));
    };
    assert.deepEqual(await brandConsent(), { [A]: false, [B]: false });
    await consent(SA, true);
    assert.deepEqual(await brandConsent(), { [A]: true, [B]: false });
    // a legacy brand with no advertiser shop can never be "consenting"
    const L = await h.brand(pool, 'Legacy', { categories: ['bags_luggage'] });
    await h.deal(pool, L, { currency: 'INR' });
    assert.equal((await brandConsent())[L], false);
    await consent(SA, false);
    assert.deepEqual((await brandConsent())[A], false);
  });

  test('28/29 end to end: consent on ranks A by its own results; revoke takes effect on the very next /offers', async () => {
    const pids = [];
    for (let i = 0; i < 40; i++) pids.push(await order());
    // no consent: both neutral, the rotation decides, so both orders occur
    const before = new Set();
    for (const p of pids) before.add(ids(await offers(p))[0]);
    assert.deepEqual(before, new Set([dA, dB]));

    await consent(SA, true);
    for (const p of pids) assert.deepEqual(ids(await offers(p)), [dA, dB], p); // 101/104 vs 0.25: beats any rotation
    const ctxOn = await loadContext(rpc, pids[0]);
    const rA = selectOffers(ctxOn).ranking.find((r) => r.dealId === dA);
    assert.equal(rA.factors.redeemTerm, 101 / 104);

    const res = await consent(SA, false);
    assert.equal(res.learning.active, false);
    const ctxOff = await loadContext(rpc, pids[0]);
    assert.equal(selectOffers(ctxOff).ranking.find((r) => r.dealId === dA).factors.redeemTerm, 0.25);
    const afterRevoke = new Set();
    for (const p of pids) afterRevoke.add(ids(await offers(p))[0]);
    assert.deepEqual(afterRevoke, new Set([dA, dB]), 'back to the neutral ranking at once');
  });

  test('B\'s redemption data never moves A\'s score, and B without consent is never scored on its own data', async () => {
    await consent(SA, true);
    const pid = await order();
    const scores = async () => Object.fromEntries(selectOffers(await loadContext(rpc, pid)).ranking.map((r) => [r.dealId, r.score]));
    const s1 = await scores();
    await setMetrics(dB, B, { serves: 1000, claims: 100, redemptions: 100 });
    const s2 = await scores();
    assert.equal(s2[dA], s1[dA], 'A unchanged by B');
    assert.equal(s2[dB], s1[dB], 'B has no consent: its redemptions do not count');
    await consent(SB, true);
    const s3 = await scores();
    assert.equal(s3[dA], s1[dA], 'A unchanged by B\'s consent');
    assert.ok(s3[dB] > s1[dB], 'B now ranked on its own results');
  });

  test('flag advertiser_learning off: consent or not, every brand gets the neutral term', async () => {
    await consent(SA, true);
    await h.flag(pool, 'advertiser_learning', false);
    const ctx = await loadContext(rpc, await order());
    for (const r of selectOffers(ctx).ranking) assert.equal(r.factors.redeemTerm, 0.25);
  });

  test('consent never overrides the competitor rule or a host block', async () => {
    await consent(SA, true);
    await pool.query(`update t_shop_install set categories = '{footwear}' where id = $1`, [H]); // A is now a competitor
    let b = await offers(await order());
    assert.deepEqual(ids(b), [dB]);
    await pool.query(`update t_shop_install set categories = '{fashion_apparel}' where id = $1`, [H]);
    await h.rule(pool, H, A, 'block');
    b = await offers(await order());
    assert.deepEqual(ids(b), [dB]);
  });
});

// ------------------------------------------------------------------------------------------- WP21

describe('WP21 coupon lift test', () => {
  beforeEach(async () => {
    await pool.query('update t_partner_deal set lift_test = true, lift_control_bp = 2000 where id = $1', [dA]); // 20% for a quick test
    await h.flag(pool, 'lift_test', true);
  });
  const T_ON = targetingFrom({ flags: { lift_test: true } });
  const expected = (pid) => assignArm(pid, { dealId: dA, liftTest: true, liftControlBp: 2000 }, T_ON);
  const serveRow = async (pid, dealId) => (await pool.query(
    'select arm, ref_token from t_offer_serve where order_public_id = $1 and deal_id = $2', [pid, dealId])).rows[0];

  test('arms stored at first serve match the deterministic assignment; link serves get website + sp, no code', async () => {
    let links = 0;
    for (let i = 0; i < 60; i++) {
      const pid = await order();
      const b = await offers(pid);
      const oa = b.offers.find((o) => o.dealId === dA);
      const ob = b.offers.find((o) => o.dealId === dB);
      const row = await serveRow(pid, dA);
      assert.equal(row.arm, expected(pid), pid);
      assert.equal(oa.mode, row.arm);
      assert.equal(ob.mode, 'coupon', 'B is not in the test');
      assert.equal((await serveRow(pid, dB)).arm, 'coupon');
      if (oa.mode === 'link') {
        links++;
        assert.equal(oa.shopUrl, `https://alpha.example/?sp=${row.ref_token}`);
      } else {
        assert.equal(oa.shopUrl, undefined);
      }
      assert.doesNotMatch(JSON.stringify(b), /"code"/);
    }
    assert.ok(links > 0 && links < 30, String(links));
  });

  test('33. same pid twice: identical order, identical serve rows, identical arms', async () => {
    const pid = await order();
    const a = await offers(pid);
    const rows1 = (await pool.query('select deal_id, arm, ref_token from t_offer_serve where order_public_id = $1 order by deal_id', [pid])).rows;
    const b = await offers(pid);
    const rows2 = (await pool.query('select deal_id, arm, ref_token from t_offer_serve where order_public_id = $1 order by deal_id', [pid])).rows;
    assert.deepEqual(a, b);
    assert.deepEqual(rows1, rows2);
  });

  test('link-arm serve: /claim answers 409 not_available (also before /offers ran); coupon arm claims', async () => {
    let linkPid = null, couponPid = null;
    while (!linkPid || !couponPid) {
      const pid = await order();
      if (expected(pid) === 'link') linkPid ??= pid;
      else couponPid ??= pid;
    }
    // before any /offers call: the claim computes the same arm
    let r = await handleClaim(rpc, claimBody(linkPid, dA));
    assert.equal(r.status, 409);
    assert.equal(r.body.error, 'not_available');
    await offers(linkPid);
    r = await handleClaim(rpc, claimBody(linkPid, dA));
    assert.deepEqual([r.status, r.body.error], [409, 'not_available']);
    // the other offer of the same order is still claimable (per offer, not per order)
    r = await handleClaim(rpc, claimBody(linkPid, dB));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await offers(couponPid);
    r = await handleClaim(rpc, claimBody(couponPid, dA));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.code);
  });

  test('a stored arm is reused after the share changes and after the flag goes off; new serves then are coupon', async () => {
    let linkPid = null;
    while (!linkPid) {
      const pid = await order();
      if (expected(pid) === 'link') linkPid = pid;
    }
    assert.equal((await offers(linkPid)).offers.find((o) => o.dealId === dA).mode, 'link');
    await pool.query('update t_partner_deal set lift_control_bp = 0 where id = $1', [dA]);
    assert.equal((await offers(linkPid)).offers.find((o) => o.dealId === dA).mode, 'link');
    await h.flag(pool, 'lift_test', false);
    assert.equal((await offers(linkPid)).offers.find((o) => o.dealId === dA).mode, 'link');
    assert.equal((await serveRow(linkPid, dA)).arm, 'link');
    await pool.query('update t_partner_deal set lift_control_bp = 2000 where id = $1', [dA]);
    for (let i = 0; i < 30; i++) {
      const pid = await order();
      assert.equal((await offers(pid)).offers.find((o) => o.dealId === dA).mode, 'coupon', 'flag off: every new serve is coupon');
      assert.equal((await serveRow(pid, dA)).arm, 'coupon');
    }
  });

  test('a token from deal A used on another brand\'s store is not attributed', async () => {
    const pid = await order();
    await offers(pid);
    const { ref_token: sp } = await serveRow(pid, dA);
    const other = await rpc('fn_order_apply', { p_shop_domain: 'adv-b.myshopify.com', p_order: {
      id: 777001, createdAt: new Date().toISOString(), currency: 'INR', totalPrice: '1500.00', financialStatus: 'paid', sp } });
    assert.equal(other.attributed, null);
    const own = await rpc('fn_order_apply', { p_shop_domain: 'adv-a.myshopify.com', p_order: {
      id: 777002, createdAt: new Date().toISOString(), currency: 'INR', totalPrice: '1500.00', financialStatus: 'paid', sp } });
    assert.equal(own.attributed, 'token');
  });
});

// ------------------------------------------------------------------------------------------- report

describe('WP21 report: GET /advertiser/offers/:id/lift', () => {
  const call = async (shopId, dealId, qs = '') => {
    const res = await liftRoute({ url: new URL(`https://x/api/admin/advertiser/offers/${dealId}/lift${qs}`), shopId, deps: { db: { rpc } } },
      { id: String(dealId) });
    return { status: res.status, body: await res.json() };
  };

  async function serveMany(n, arm, dealId = dA) {
    const pids = [];
    for (let i = 0; i < n; i++) pids.push(`lift-${arm}-${dealId}-${i}`);
    await pool.query(
      `insert into t_offer_serve (order_public_id, deal_id, host_shop_id, position, ref_token, arm)
       select p, $2, $3, 1, substr(md5(p), 1, 16), $4 from unnest($1::text[]) p`, [pids, dealId, H, arm]);
    return pids;
  }
  async function attribute(pids, totals, matched = 'token', status = 'confirmed', shop = SA, dealId = dA) {
    let oid = (await pool.query('select coalesce(max(order_id), 0) m from t_attributed_order')).rows[0].m;
    for (let i = 0; i < totals.length; i++) {
      await pool.query(
        `insert into t_attributed_order (advertiser_shop_id, order_id, serve_pid, deal_id, arm, matched_by, order_total, currency, status,
                                         order_created_at, served_at)
         select $1, $2, s.order_public_id, s.deal_id, s.arm, $3, $4, 'INR', $5, now(), s.served_at
           from t_offer_serve s where s.order_public_id = $6 and s.deal_id = $7`,
        [shop, Number(oid) + i + 1, matched, totals[i], status, pids[i], dealId]);
    }
  }

  test('ownership: only the advertiser that owns the offer can read it; other offers and shops get 404', async () => {
    await pool.query('update t_partner_deal set lift_test = true where id = $1', [dA]);
    assert.equal((await call(SA, dA)).status, 200);
    assert.deepEqual(await call(SB, dA), { status: 404, body: { error: 'offer_not_found' } });
    assert.deepEqual(await call(H, dA), { status: 404, body: { error: 'offer_not_found' } });
    assert.equal((await call(SA, 99999)).status, 404);
    assert.equal((await call(SA, 'abc')).status, 404);
    assert.equal((await call(SA, dA, '?from=2026-13-01')).status, 400);
    assert.equal((await call(SA, dA, '?from=2026-12-05&to=2026-12-01')).status, 400);
  });

  test('not in the test: 404 not_in_test, unless it already has link-arm serves (stopped test keeps its report)', async () => {
    assert.deepEqual(await call(SB, dB), { status: 404, body: { error: 'not_in_test' } });
    await serveMany(3, 'link', dB);
    const r = await call(SB, dB);
    assert.equal(r.status, 200);
    assert.equal(r.body.inTest, false);
    assert.equal(r.body.running, false);
  });

  test('counts per arm from fn_lift_counts; small samples say "Not enough data yet" with no comparison', async () => {
    await pool.query('update t_partner_deal set lift_test = true where id = $1', [dA]);
    assert.equal((await call(SA, dA)).body.running, false, 'flag lift_test off: test not running');
    await h.flag(pool, 'lift_test', true);
    const c = await serveMany(40, 'coupon');
    const l = await serveMany(10, 'link');
    await attribute(c.slice(0, 4), [1000, 1200, 800, 600]);
    await attribute(c.slice(4, 6), [500, 500], 'code'); // code-only: secondary count only
    await attribute(c.slice(6, 7), [900], 'token', 'reversed'); // refunded: never counted
    await attribute(l.slice(0, 1), [700]);
    const { status, body } = await call(SA, dA);
    assert.equal(status, 200);
    assert.equal(body.status, 'not_enough_data');
    assert.equal(body.running, true);
    assert.equal(body.controlShare, 0.05);
    assert.equal(body.tz, 'UTC');
    assert.equal(body.currency, 'INR');
    assert.deepEqual([body.arms.coupon.serves, body.arms.coupon.orders, body.arms.coupon.ordersAny], [40, 4, 6]);
    assert.deepEqual([body.arms.link.serves, body.arms.link.orders], [10, 1]);
    assert.equal(body.arms.coupon.revenuePerServe, 90); // 3600 / 40
    assert.equal(body.diff, null);
    assert.equal(body.revenueDiff, null);
    assert.equal(body.headline, 'Not enough data yet');
  });

  test('thresholds from t_targeting_config.lift; a clear result reports the Newcombe interval', async () => {
    await pool.query('update t_partner_deal set lift_test = true where id = $1', [dA]);
    await pool.query(`update t_targeting_config set value = value || '{"min_serves_per_arm":10,"min_orders_total":10,"min_orders_control":2}' where key = 'lift'`);
    const c = await serveMany(100, 'coupon');
    const l = await serveMany(100, 'link');
    await attribute(c.slice(0, 30), Array(30).fill(1000));
    await attribute(l.slice(0, 3), Array(3).fill(1000));
    const { body } = await call(SA, dA);
    assert.equal(body.status, 'result');
    assert.equal(body.diff.ordersPer1000, 270);
    assert.match(body.message, /^Your coupon added about 270 orders per 1,000 views \(range /);
    assert.equal(body.relativeLift, null, 'fewer than 10 link orders');
    await pool.query(`update t_targeting_config set value = value || '{"min_serves_per_arm":1000,"min_orders_total":30,"min_orders_control":5}' where key = 'lift'`);
  });
});
