// Fixes for the independent review of Update 2 (docs/v2/review/REVIEW_U2.md), migration 022 and the api changes.
// Local Postgres only (helpers.mjs); never Supabase, Shopify or an email provider.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, beforeEach, describe, test } from 'node:test';
import * as h from './helpers.mjs';
import { handleClaim, handleIngest, handleOffers } from '../lib/handlers.ts';
import { hostBrandList } from '../lib/selection.ts';
import { jitFromLookup } from '../lib/verify.ts';
import { publicId } from '../../_shared/orders.ts';
import * as v6 from './fixtures/api_v6/handlers.ts';

const HOST = 'fx-host.myshopify.com';
const ADV_DOMAIN = 'fx-adv.myshopify.com';
const ADV_PRIMARY = 'fx-adv.example.com';
let pool, rpc, H, ADV, B, dS, dU;
let seq = 8_800_000;

const sha = (s) => createHash('sha256').update(s).digest('hex');
const one = (rows) => (Array.isArray(rows) ? rows[0] : rows);
const q1 = async (sql, args = []) => (await pool.query(sql, args)).rows[0];

before(async () => { const db = await h.setupDb(); pool = db.pool; rpc = db.rpc; });
after(async () => { await pool.end(); });
beforeEach(async () => {
  await h.reset(pool);
  await pool.query('truncate t_api_rate, t_email_outbox, t_order_refund, t_reconcile_state restart identity cascade');
  H = await h.shop(pool, HOST, { categories: ['fashion_apparel'], currency: 'INR' });
  await h.verifyHost(pool, H);
  ADV = await h.shop(pool, ADV_DOMAIN, { categories: ['fashion_apparel'] });
  await pool.query(`update t_shop_install set is_advertiser = true, advertiser_enabled_at = now(), primary_domain = $2,
                    granted_scopes = 'read_orders,write_discounts' where id = $1`, [ADV, ADV_PRIMARY]);
  // Approved as an apparel brand: a competitor of the apparel host, so it is hidden there.
  B = await h.brand(pool, 'FxAdv', { categories: ['fashion_apparel'], shopId: ADV, website: `https://${ADV_PRIMARY}`,
    storeIdentifier: ADV_DOMAIN });
  dS = await h.deal(pool, B, { currency: 'INR', title: 'Approved title' });
});

async function order(shop = HOST, extra = {}) {
  const id = String(++seq);
  const pid = (await handleIngest(rpc, { storeType: 'shopify', shopDomain: shop, orderIdentifier: id, ...extra })).body.pid;
  return { id, pid };
}
async function hostOrder(o, x = {}) {
  await pool.query(`insert into t_host_order (shop_id, order_id, order_public_id, total_price, currency, order_created_at,
                    cancelled_at, financial_status, refunded_amount) values ($1, $2, $3, $4, 'INR', $5, $6, $7, $8)`,
  [H, o.id, o.pid, x.total ?? 900, x.createdAt ?? new Date(), x.cancelledAt ?? null, x.financialStatus ?? 'paid', x.refunded ?? 0]);
}
const offersFor = async (pid) => (await handleOffers(rpc, new URLSearchParams({ pid }))).body;
const put = (patch) => rpc('fn_advertiser_brand_put', { p_shop_id: ADV, p_patch: patch });
const pendingRev = async (dealId = null) => q1(
  'select * from t_brand_revision where brand_id = $1 and deal_id is not distinct from $2 and status = $3', [B, dealId, 'pending']);
const claimV2 = (dealId, pid, email = 'buyer@example.com') => rpc('fn_claim_offer_v2', {
  p_deal_id: dealId, p_pid: pid, p_host_shop_id: H, p_contact_hash: sha(email), p_email: email, p_name: '',
  p_consent_version: h.CONSENT_VERSION, p_reminder: false, p_reminder_version: null, p_require_verified: true,
});
const claimV6 = (dealId, pid, host = H, email = 'v6@example.com') => rpc('fn_claim_offer', {
  p_deal_id: dealId, p_pid: pid, p_host_shop_id: host, p_contact_hash: sha(email), p_email: email, p_name: '',
});

// ------------------------------------------------------------------------------------------------ H1
describe('H1: brand and offer changes after approval wait for review', () => {
  test('category dodge: an approved apparel brand that relabels itself "footwear" stays hidden at apparel hosts until approved', async () => {
    const o = await order();
    assert.equal((await offersFor(o.pid)).offers.length, 0, 'same category: hidden');
    const r = await put({ categories: ['footwear'] });
    assert.deepEqual(r.categories, ['fashion_apparel']);
    assert.deepEqual(r.pendingReview.fields, { categories: ['footwear'] });
    const o2 = await order();
    assert.equal((await offersFor(o2.pid)).offers.length, 0, 'while pending: old AND new categories, still hidden');
    // The merchant dashboard says the same (one rule set).
    const list = hostBrandList(await rpc('fn_host_brand_context', { p_shop_id: H }));
    assert.equal(list.find((x) => x.brandId === String(B))?.reason, 'same_category');
    // Shoperks approves: now it is a footwear brand and may be shown on the apparel store.
    const row = (await rpc('fn_review_queue', {})).find((x) => x.kind === 'brand_revision');
    assert.equal(row.kind, 'brand_revision');
    assert.deepEqual(row.live.categories, ['fashion_apparel']);
    assert.deepEqual(row.proposed, { categories: ['footwear'] });
    assert.equal((await rpc('fn_review_revision', { p_revision_id: row.item_id, p_approve: true, p_note: null })).approved, true);
    assert.deepEqual((await q1('select categories from t_partner_brand where id = $1', [B])).categories, ['footwear']);
    const o3 = await order();
    assert.deepEqual((await offersFor(o3.pid)).offers.map((x) => x.dealId), [dS]);
  });

  test('a pending category can only hide more: a category the host blocks hides the brand at once', async () => {
    await pool.query(`update t_partner_brand set categories = '{gifts}' where id = $1`, [B]);
    await h.blockCategory(pool, H, 'footwear');
    const o = await order();
    assert.deepEqual((await offersFor(o.pid)).offers.map((x) => x.dealId), [dS]);
    await put({ categories: ['gifts', 'footwear'] });
    const o2 = await order();
    const sel = await offersFor(o2.pid);
    assert.equal(sel.offers.length, 0, 'pending footwear is blocked by the host');
    // Rejected: the live categories never changed and the brand shows again.
    const rev = await pendingRev();
    assert.equal((await rpc('fn_review_revision', { p_revision_id: rev.id, p_approve: false, p_note: 'not footwear' })).approved, false);
    const o3 = await order();
    assert.deepEqual((await offersFor(o3.pid)).offers.map((x) => x.dealId), [dS]);
  });

  test('name, logo, tagline and website changes keep the live values; undoing a change withdraws it', async () => {
    await pool.query(`update t_partner_brand set categories = '{gifts}' where id = $1`, [B]);
    const r = await put({ name: 'FxAdv New', tagline: 'New line', logo: `https://${ADV_PRIMARY}/logo.png`,
      website: `https://www.${ADV_PRIMARY}/sale`, supportEmail: 'help@fx-adv.example.com' });
    assert.equal(r.name, 'FxAdv');
    assert.equal(r.website, `https://${ADV_PRIMARY}`);
    assert.equal(r.supportEmail, 'help@fx-adv.example.com', 'support email is not reviewed');
    assert.deepEqual(Object.keys(r.pendingReview.fields).sort(), ['logo', 'name', 'tagline', 'website']);
    const o = await order();
    assert.equal((await offersFor(o.pid)).offers[0].brand.name, 'FxAdv', 'buyers see the approved name');
    const back = await put({ name: 'FxAdv', tagline: '', logo: '', website: `https://${ADV_PRIMARY}` });
    assert.equal(back.pendingReview, null);
    assert.equal((await q1(`select status from t_brand_revision where brand_id = $1`, [B])).status, 'withdrawn');
  });

  test('website: own primary domain (with or without www) or myshopify only; anything else is refused', async () => {
    for (const w of [`https://${ADV_PRIMARY}/x`, `https://www.${ADV_PRIMARY}`, `https://${ADV_DOMAIN}`]) {
      assert.equal((await put({ website: w })).error, undefined, w);
    }
    for (const w of ['https://evil.example', `https://${ADV_PRIMARY}.evil.example`, `http://${ADV_PRIMARY}`,
      `https://user@${ADV_PRIMARY}`, `https://${ADV_PRIMARY}:444/`, `https://evil.example/${ADV_PRIMARY}`, 'javascript:alert(1)']) {
      assert.equal((await put({ website: w })).error, 'website_not_own_domain', w);
    }
  });

  test('a taken name is refused when the change is submitted', async () => {
    await h.brand(pool, 'Taken Name');
    assert.equal((await put({ name: 'Taken Name' })).error, 'name_taken');
    assert.equal(await pendingRev(), undefined);
  });

  test('offer copy: a live offer of an approved brand keeps its title until Shoperks approves the new one', async () => {
    await pool.query(`update t_partner_brand set categories = '{gifts}' where id = $1`, [B]);
    await rpc('fn_legal_accept', { p_shop_id: ADV, p_doc: 'advertiser_terms', p_version: h.CONSENT_VERSION, p_user: '1' });
    const r = await rpc('fn_advertiser_offer_update', { p_shop_id: ADV, p_deal_id: dS,
      p_patch: { title: 'Best deal in the world', description: 'Trust me', maxClaims: 500 } });
    assert.equal(r.title, 'Approved title');
    assert.equal(r.maxClaims, 500, 'non-copy fields apply at once');
    assert.deepEqual(r.pendingReview.fields, { title: 'Best deal in the world', description: 'Trust me' });
    const o = await order();
    assert.equal((await offersFor(o.pid)).offers[0].title, 'Approved title');
    const q = await rpc('fn_review_queue', {});
    const rev = q.find((x) => x.kind === 'offer_revision');
    assert.equal(rev.live.title, 'Approved title');
    await rpc('fn_review_revision', { p_revision_id: rev.item_id, p_approve: true, p_note: null });
    const o2 = await order();
    assert.equal((await offersFor(o2.pid)).offers[0].title, 'Best deal in the world');
    // fn_review_offer: post-moderation of a new offer's copy (pause when it is not acceptable).
    assert.equal((await rpc('fn_review_offer', { p_deal_id: dS, p_ok: false })).ok, false);
    assert.equal((await q1('select status from t_partner_deal where id = $1', [dS])).status, 'paused');
  });

  test('the founder queue lists brands waiting for their first review and unreviewed new offers of approved brands', async () => {
    const S2 = await h.shop(pool, 'fx-new.myshopify.com');
    const nb = await h.brand(pool, 'FxNew', { shopId: S2, reviewStatus: 'pending', categories: ['pets'] });
    const q = await rpc('fn_review_queue', {});
    assert.ok(q.some((x) => x.kind === 'brand_first_review' && Number(x.brand_id) === nb));
    assert.ok(q.some((x) => x.kind === 'new_offer_copy' && Number(x.deal_id) === dS));
    await rpc('fn_advertiser_review', { p_brand_id: B, p_approve: true });
    assert.ok(!(await rpc('fn_review_queue', {})).some((x) => x.kind === 'new_offer_copy' && Number(x.deal_id) === dS),
      'approving the brand marks its offers reviewed');
  });
});

// ------------------------------------------------------------------------------------------------ M1
describe('M1: fn_claim_offer (what api v6 calls) is safe on its own', () => {
  beforeEach(async () => {
    await pool.query(`update t_partner_brand set categories = '{gifts}' where id = $1`, [B]);
    dU = await h.deal(pool, B, { codeMode: 'unique', currency: 'INR' });
    await h.uniqueCodes(pool, dU, ADV, ['FX-M1-0001', 'FX-M1-0002', 'FX-M1-0003']);
  });

  test('no unique code for a made-up order, a missing host, a cancelled order or a link serve; ok once verified', async () => {
    const o = await order();
    assert.equal(one(await claimV6(dU, o.pid)).status, 'order_unverified');
    assert.equal(one(await claimV6(dU, o.pid, null)).status, 'order_unverified');
    const c = await order();
    await hostOrder(c, { cancelledAt: new Date(), financialStatus: 'voided' });
    assert.equal(one(await claimV6(dU, c.pid)).status, 'order_cancelled');
    const l = await order();
    await hostOrder(l);
    await rpc('fn_record_serves_v2', { p_pid: l.pid, p_host_shop_id: H, p_deal_ids: [dU], p_arms: ['link'] });
    assert.equal(one(await claimV6(dU, l.pid)).status, 'not_available');
    await hostOrder(o);
    const ok = one(await claimV6(dU, o.pid));
    assert.equal(ok.status, 'ok');
    assert.match(ok.code, /^FX-M1-/);
    assert.equal(one(await claimV6(dU, o.pid)).code, ok.code, 'retry: same answer');
    assert.equal((await q1(`select count(*)::int n from t_issued_code where status = 'assigned'`)).n, 1);
  });

  test('shared-code deals are unchanged (no host order needed)', async () => {
    const o = await order();
    assert.equal(one(await claimV6(dS, o.pid)).status, 'ok');
  });
});

// ------------------------------------------------------------------------------------------------ M2
describe('M2: the lift test never leaves an order with nothing to claim', () => {
  beforeEach(async () => {
    await pool.query(`update t_partner_brand set categories = '{gifts}' where id = $1`, [B]);
    await pool.query(`update t_partner_deal set lift_test = true, lift_control_bp = 2000 where id = $1`, [dS]);
    await h.flag(pool, 'lift_test', true);
  });

  test('a single in-test offer is always a claimable coupon, stored as excluded, and counted in neither arm', async () => {
    let excluded = 0;
    for (let i = 0; i < 40; i++) {
      const o = await order();
      const body = await offersFor(o.pid);
      assert.equal(body.offers.length, 1);
      assert.equal(body.offers[0].mode, 'coupon', 'never a lonely link card');
      excluded += (await q1('select lift_excluded from t_offer_serve where order_public_id = $1', [o.pid])).lift_excluded ? 1 : 0;
      if (i === 0) {
        const r = await handleClaim(rpc, { pid: o.pid, dealId: dS, email: 'm2@example.com', name: '', consent: true,
          consentVersion: h.CONSENT_VERSION });
        assert.equal(r.status, 200, JSON.stringify(r.body));
      }
    }
    assert.equal(excluded, 40);
    const today = new Date().toISOString().slice(0, 10);
    assert.deepEqual(await rpc('fn_lift_counts', { p_deal_id: dS, p_from: today, p_to: today }), []);
  });

  test('with a second (coupon) offer the first one is in the test: some orders get the link arm, none are excluded', async () => {
    const B2 = await h.brand(pool, 'FxSecond', { categories: ['pets'] });
    await h.deal(pool, B2, { currency: 'INR' });
    let links = 0;
    for (let i = 0; i < 60; i++) {
      const o = await order();
      const body = await offersFor(o.pid);
      assert.equal(body.offers.length, 2);
      assert.ok(body.offers.some((x) => x.mode === 'coupon'));
      if (body.offers.find((x) => x.dealId === dS).mode === 'link') links++;
    }
    assert.ok(links > 0, 'the link arm is still assigned (20% control share)');
    assert.equal((await q1('select count(*)::int n from t_offer_serve where lift_excluded')).n, 0);
  });
});

// ------------------------------------------------------------------------------------------------ M3 + H2
describe('M3: cancelled, refunded or stale host orders never unlock a code (and H2 fail-safe)', () => {
  beforeEach(async () => {
    await pool.query(`update t_partner_brand set categories = '{gifts}' where id = $1`, [B]);
    dU = await h.deal(pool, B, { codeMode: 'unique', currency: 'INR' });
    await h.uniqueCodes(pool, dU, ADV, ['FX-M3-0001', 'FX-M3-0002']);
  });
  const claimApi = (pid, deps = {}) => handleClaim(rpc, { pid, dealId: dU, email: 'm3@example.com', name: '', consent: true,
    consentVersion: h.CONSENT_VERSION }, {}, deps);

  test('fully refunded, voided and over-30-day host orders answer not_available (final, no retry)', async () => {
    for (const x of [{ refunded: 900 }, { financialStatus: 'voided' }, { financialStatus: 'refunded' },
      { createdAt: new Date(Date.now() - 40 * 86_400_000) }]) {
      const o = await order();
      await hostOrder(o, x);
      const r = await claimApi(o.pid);
      assert.deepEqual([r.status, r.body.error], [409, 'not_available'], JSON.stringify(x));
      assert.equal(one(await claimV2(dU, o.pid)).status, 'order_cancelled');
    }
    assert.equal((await q1(`select count(*)::int n from t_issued_code where status = 'assigned'`)).n, 0);
  });

  test('a claim whose host order is cancelled later keeps its code and is marked for Update 3 host earnings', async () => {
    const o = await order();
    await rpc('fn_order_apply', { p_shop_domain: HOST, p_order: { id: o.id, pid: o.pid, totalPrice: '900', currency: 'INR',
      financialStatus: 'paid', createdAt: new Date().toISOString() } });
    assert.equal((await claimApi(o.pid)).status, 200);
    await rpc('fn_order_apply', { p_shop_domain: HOST, p_order: { id: o.id, pid: o.pid, totalPrice: '900', currency: 'INR',
      financialStatus: 'voided', cancelledAt: new Date().toISOString() } });
    const a = await q1('select code, host_order_cancelled_at, status from t_coupon_allocation where order_public_id = $1', [o.pid]);
    assert.ok(a.host_order_cancelled_at);
    assert.match(a.code, /^FX-M3-/);
    assert.equal((await q1('select status from t_issued_code where code = $1', [a.code])).status, 'assigned');
  });

  test('JIT lookup (H2 fail-safe): an old order or a different total is not trusted, and is logged without buyer data', async () => {
    const logs = [];
    const facts = (o, x) => async () => ({ id: o.id, pid: o.pid, currency: 'INR', totalPrice: '1499.00',
      createdAt: new Date().toISOString(), financialStatus: 'paid', ...x });
    const o = await order(HOST, { amount: '1499', currency: 'INR' });
    const stale = await claimApi(o.pid, { jitVerify: jitFromLookup(rpc, facts(o, { createdAt: '2025-01-01T00:00:00Z' }), (l) => logs.push(l)) });
    assert.equal(stale.body.error, 'order_unverified');
    await pool.query('truncate t_api_rate');
    const other = await claimApi(o.pid, { jitVerify: jitFromLookup(rpc, facts(o, { totalPrice: '120.00' }), (l) => logs.push(l)) });
    assert.equal(other.body.error, 'order_unverified');
    assert.deepEqual(logs.map((l) => JSON.parse(l)), [
      { event: 'host_order_mismatch', hostShopId: H, reason: 'jit_stale' },
      { event: 'host_order_mismatch', hostShopId: H, reason: 'jit_amount' },
    ]);
    assert.ok(logs.every((l) => !l.includes(o.pid) && !l.includes('@')));
    await pool.query('truncate t_api_rate');
    const ok = await claimApi(o.pid, { jitVerify: jitFromLookup(rpc, facts(o, {}), (l) => logs.push(l)) });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
  });

  test('a Thank You id that is not the webhook id never verifies (no code issued)', async () => {
    const o = await order();
    // The webhook carries a DIFFERENT order id for the same purchase: its pid does not match the portal pid.
    await rpc('fn_order_apply', { p_shop_domain: HOST, p_order: { id: String(Number(o.id) + 5_000_000), pid: 'x',
      totalPrice: '900', currency: 'INR', financialStatus: 'paid', createdAt: new Date().toISOString() } });
    assert.equal(one(await claimV2(dU, o.pid)).status, 'order_unverified');
    const r = await rpc('fn_order_apply', { p_shop_domain: HOST, p_order: { id: o.id, pid: 'not-the-real-pid',
      totalPrice: '900', currency: 'INR', financialStatus: 'paid', createdAt: new Date().toISOString() } });
    assert.equal(r.pidMismatch, true, 'the caller pid is ignored and the mismatch reported');
    assert.equal((await q1('select order_public_id from t_host_order where order_id = $1', [o.id])).order_public_id,
      publicId('shopify', o.id, HOST));
  });
});

// ------------------------------------------------------------------------------------------------ M4
describe('M4: shop/redact and customers/redact cover the Update 2 data', () => {
  test('shop/redact of an advertiser: offers end, codes void without Shopify ids, cohorts closed, ids and staff ids gone', async () => {
    dU = await h.deal(pool, B, { codeMode: 'unique', currency: 'INR' });
    const coh = await h.uniqueCodes(pool, dU, ADV, ['FX-M4-0001', 'FX-M4-0002']);
    await pool.query(`update t_discount_cohort set shopify_discount_gid = 'gid://shopify/DiscountCodeNode/9' where id = $1`, [coh]);
    await pool.query(`update t_issued_code set shopify_code_gid = 'gid://shopify/DiscountRedeemCode/' || id`);
    await pool.query(`update t_issued_code set status = 'assigned' where code = 'FX-M4-0002'`);
    await rpc('fn_legal_accept', { p_shop_id: ADV, p_doc: 'advertiser_terms', p_version: h.CONSENT_VERSION, p_user: '4242' });
    const o = await order();
    const [s] = await rpc('fn_record_serves_v2', { p_pid: o.pid, p_host_shop_id: H, p_deal_ids: [dS], p_arms: ['coupon'] });
    await rpc('fn_order_apply', { p_shop_domain: ADV_DOMAIN, p_order: { id: '777001', pid: 'x', totalPrice: '500', currency: 'INR',
      financialStatus: 'paid', sp: s.ref_token, createdAt: new Date().toISOString() } });
    await rpc('fn_reconcile_done', { p_shop_id: ADV, p_cursor: new Date().toISOString(), p_error: null });
    await rpc('fn_refund_apply', { p_shop_domain: ADV_DOMAIN, p_order_id: 777001, p_refund_id: 1, p_amount: 10, p_created_at: null });
    await put({ name: 'Pending Name' });

    await rpc('fn_shop_redact', { p_shop_domain: ADV_DOMAIN });
    const si = await q1('select primary_domain, advertiser_enabled_at from t_shop_install where id = $1', [ADV]);
    assert.deepEqual(si, { primary_domain: null, advertiser_enabled_at: null });
    assert.deepEqual((await pool.query(`select distinct status from t_partner_deal where brand_id = $1`, [B])).rows, [{ status: 'ended' }]);
    const codes = (await pool.query('select code, status, shopify_code_gid from t_issued_code order by code')).rows;
    assert.deepEqual(codes, [{ code: 'FX-M4-0001', status: 'void', shopify_code_gid: null },
      { code: 'FX-M4-0002', status: 'assigned', shopify_code_gid: null }]);
    assert.deepEqual(await q1('select status, shopify_discount_gid from t_discount_cohort where id = $1', [coh]),
      { status: 'closed', shopify_discount_gid: null });
    const ao = await q1('select order_id, order_total from t_attributed_order');
    assert.ok(Number(ao.order_id) < 0, 'order id removed');
    assert.equal(Number(ao.order_total), 500, 'counts kept');
    for (const t of ['t_order_refund', 't_reconcile_state', 't_brand_revision']) {
      assert.equal((await q1(`select count(*)::int n from ${t}`)).n, 0, t);
    }
    assert.equal((await q1('select discount_link_host from t_partner_brand where id = $1', [B])).discount_link_host, null);
    assert.deepEqual(await q1('select accepted_by, revoked_at is not null r from t_legal_acceptance where shop_id = $1', [ADV]),
      { accepted_by: '0', r: true });
  });

  test('customers/redact with orders_to_redact: host order and refunds deleted, advertiser order ids removed, tokens dropped', async () => {
    await pool.query(`update t_partner_brand set categories = '{gifts}' where id = $1`, [B]);
    // Host side: a claim on a host order of HOST.
    const o = await order();
    await hostOrder(o);
    const [s] = await rpc('fn_record_serves_v2', { p_pid: o.pid, p_host_shop_id: H, p_deal_ids: [dS], p_arms: ['coupon'] });
    const c = await handleClaim(rpc, { pid: o.pid, dealId: dS, email: 'gone@example.com', name: '', consent: true,
      consentVersion: h.CONSENT_VERSION });
    assert.equal(c.status, 200);
    await pool.query(`update t_coupon_allocation set ref_token = $2 where order_public_id = $1`, [o.pid, s.ref_token]);
    await rpc('fn_refund_apply', { p_shop_domain: HOST, p_order_id: Number(o.id), p_refund_id: 5, p_amount: 1, p_created_at: null });
    await rpc('fn_customer_redact', { p_shop_domain: HOST, p_email: 'gone@example.com', p_contact_hash: sha('gone@example.com'),
      p_pids: [o.pid] });
    assert.equal((await q1('select count(*)::int n from t_host_order where shop_id = $1', [H])).n, 0);
    assert.equal((await q1('select count(*)::int n from t_order_refund where shop_id = $1', [H])).n, 0);
    assert.deepEqual(await q1('select contact_email, contact_hash, ref_token from t_coupon_allocation where order_public_id = $1', [o.pid]),
      { contact_email: null, contact_hash: null, ref_token: null });

    // Advertiser side: an attributed order of ADV, redacted by ADV with the advertiser's own order id.
    const o2 = await order();
    const [s2] = await rpc('fn_record_serves_v2', { p_pid: o2.pid, p_host_shop_id: H, p_deal_ids: [dS], p_arms: ['coupon'] });
    await rpc('fn_order_apply', { p_shop_domain: ADV_DOMAIN, p_order: { id: '888001', pid: 'x', totalPrice: '300', currency: 'INR',
      financialStatus: 'paid', sp: s2.ref_token, createdAt: new Date().toISOString() } });
    await rpc('fn_customer_redact', { p_shop_domain: ADV_DOMAIN, p_email: '', p_contact_hash: '',
      p_pids: [publicId('shopify', '888001', ADV_DOMAIN), publicId('shopify', '888001', 'someone-else.myshopify.com')] });
    const ao = await q1('select order_id, order_total from t_attributed_order');
    assert.ok(Number(ao.order_id) < 0);
    assert.equal(Number(ao.order_total), 300);
  });
});

// ------------------------------------------------------------------------------------------------ L2, L6, L7
describe('low findings', () => {
  test('L2: owner check: a "taken" code becomes available only when it belongs to the cohort\'s own discount', async () => {
    const coh = Number((await q1(`insert into t_discount_cohort (deal_id, cohort_no, serve_from, serve_until, code_expires_at, status,
        shopify_discount_gid) values ($1, 1, now() - interval '1 day', now() + interval '6 days', now() + interval '27 days', 'live',
        'gid://shopify/DiscountCodeNode/1') returning id`, [dS])).id);
    await pool.query(`update t_shop_install set uninstalled_at = null where id = $1`, [ADV]);
    const [job] = await rpc('fn_code_import_create', { p_cohort_id: coh, p_codes: ['FX-L2-MINE', 'FX-L2-THEIRS'] });
    await rpc('fn_code_import_started', { p_job_id: job.job_id, p_bulk_gid: 'gid://shopify/DiscountRedeemCodeBulkCreation/1' });
    await rpc('fn_code_import_started', { p_job_id: job.job_id, p_bulk_gid: 'gid://shopify/DiscountRedeemCodeBulkCreation/2' });
    await rpc('fn_code_import_finish', { p_job_id: job.job_id, p_results: JSON.stringify([
      { code: 'FX-L2-MINE', gid: null, error: 'Code has already been taken' },
      { code: 'FX-L2-THEIRS', gid: null, error: 'Code must be unique' }]) });
    const checks = await rpc('fn_code_owner_checks', { p_limit: 10 });
    assert.deepEqual(checks.map((c) => c.code).sort(), ['FX-L2-MINE', 'FX-L2-THEIRS']);
    const id = (code) => checks.find((c) => c.code === code).code_id;
    assert.equal(await rpc('fn_code_owner_set', { p_code_id: id('FX-L2-MINE'), p_owner_discount_gid: 'gid://shopify/DiscountCodeNode/1',
      p_code_gid: 'gid://shopify/DiscountRedeemCode/5' }), 'available');
    assert.equal(await rpc('fn_code_owner_set', { p_code_id: id('FX-L2-THEIRS'), p_owner_discount_gid: 'gid://shopify/DiscountCodeNode/77',
      p_code_gid: null }), 'failed');
    assert.deepEqual(await rpc('fn_code_owner_checks', { p_limit: 10 }), []);
  });

  test('L6: a category bucket needs 3 stores in the trailing 90 days AND in the asked range', async () => {
    const hosts = [];
    for (const n of ['a', 'b', 'c']) hosts.push(await h.shop(pool, `fx-l6-${n}.myshopify.com`, { categories: ['pets'] }));
    // 3 pet stores, but only 100 days ago: outside the fixed window, so the bucket is merged into "Other stores".
    for (const id of hosts) {
      await pool.query(`insert into t_daily_metrics (day, host_shop_id, brand_id, deal_id, serves, claims)
                        values ((now() at time zone 'utc')::date - 100, $1, $2, $3, 10, 1)`, [id, B, dS]);
    }
    const day = (d) => new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10);
    const rows = await rpc('fn_metrics_rows_v2', { p_role: 'advertiser', p_shop_id: ADV, p_from: day(110), p_to: day(90),
      p_group_by: 'host_category', p_deal_id: null });
    assert.deepEqual(rows.map((r) => r.key), ['_other']);
    // The same stores inside the window: the bucket is shown.
    for (const id of hosts) {
      await pool.query(`insert into t_daily_metrics (day, host_shop_id, brand_id, deal_id, serves, claims)
                        values ((now() at time zone 'utc')::date - 5, $1, $2, $3, 10, 1)`, [id, B, dS]);
    }
    const rows2 = await rpc('fn_metrics_rows_v2', { p_role: 'advertiser', p_shop_id: ADV, p_from: day(10), p_to: day(0),
      p_group_by: 'host_category', p_deal_id: null });
    assert.deepEqual(rows2.map((r) => r.key), ['pets']);
  });

  test('L7: fn_advertiser_state pins pg_temp last in its search_path', async () => {
    const r = await q1(`select proconfig from pg_proc where proname = 'fn_advertiser_state'`);
    assert.deepEqual(r.proconfig, ['search_path=app_private, public, pg_temp']);
  });
});

// ------------------------------------------------------------------------------------------------ re-review R1 to R5
describe('re-review (R1 to R5)', () => {
  const terms = () => rpc('fn_legal_accept', { p_shop_id: ADV, p_doc: 'advertiser_terms', p_version: h.CONSENT_VERSION, p_user: '1' });
  const OFFER = { discountType: 'percentage', discountValue: 10, endsAt: day(40), maxClaims: 100 };
  function day(d) { return new Date(Date.now() + d * 86_400_000).toISOString(); }

  test('R1: ending an offer and publishing reworded copy waits for review; approved copy may be reused', async () => {
    await pool.query(`update t_partner_brand set categories = '{gifts}' where id = $1`, [B]);
    await terms();
    await rpc('fn_review_offer', { p_deal_id: dS, p_ok: true });            // 'Approved title' is reviewed copy
    await rpc('fn_advertiser_offer_action', { p_shop_id: ADV, p_deal_id: dS, p_action: 'end' });
    const sneaky = await rpc('fn_advertiser_offer_create', { p_shop_id: ADV, p_offer: { ...OFFER, title: 'Best deal in the world' } });
    assert.equal(sneaky.status, 'pending_review');
    const o = await order();
    assert.equal((await offersFor(o.pid)).offers.length, 0, 'not served before review');
    assert.ok((await rpc('fn_review_queue', {})).some((x) => x.kind === 'new_offer_copy' && x.deal_id === sneaky.id));
    // Pause and resume does not skip it either.
    await rpc('fn_advertiser_offer_action', { p_shop_id: ADV, p_deal_id: Number(sneaky.id), p_action: 'pause' });
    assert.equal((await rpc('fn_advertiser_offer_action', { p_shop_id: ADV, p_deal_id: Number(sneaky.id), p_action: 'resume' })).status,
      'pending_review');
    const reused = await rpc('fn_advertiser_offer_create', { p_shop_id: ADV, p_offer: { ...OFFER, title: 'Approved title', description: '' } });
    assert.equal(reused.status, 'live', 'copy Shoperks already approved goes live');
    await rpc('fn_review_offer', { p_deal_id: Number(sneaky.id), p_ok: true });
    assert.equal((await q1('select status from t_partner_deal where id = $1', [sneaky.id])).status, 'live');
  });

  test('R2: a stored link serve whose coupon partner is gone becomes a claimable excluded coupon', async () => {
    await pool.query(`update t_partner_brand set categories = '{gifts}' where id = $1`, [B]);
    await pool.query(`update t_partner_deal set lift_test = true, lift_control_bp = 2000 where id = $1`, [dS]);
    await h.flag(pool, 'lift_test', true);
    const B2 = await h.brand(pool, 'FxPartner', { categories: ['pets'] });
    const d2 = await h.deal(pool, B2, { currency: 'INR' });
    let o;
    for (let i = 0; i < 200 && !o; i++) {
      const x = await order();
      const body = await offersFor(x.pid);
      if (body.offers.find((y) => y.dealId === dS)?.mode === 'link') o = x;
    }
    assert.ok(o, 'found an order with the link arm');
    await pool.query(`update t_partner_deal set status = 'ended' where id = $1`, [d2]);   // the coupon offer is gone
    const body = await offersFor(o.pid);
    assert.deepEqual(body.offers.map((x) => [x.dealId, x.mode]), [[dS, 'coupon']]);
    assert.deepEqual(await q1('select arm, lift_excluded from t_offer_serve where order_public_id = $1 and deal_id = $2', [o.pid, dS]),
      { arm: 'coupon', lift_excluded: true });
    const r = await handleClaim(rpc, { pid: o.pid, dealId: dS, email: 'r2@example.com', name: '', consent: true,
      consentVersion: h.CONSENT_VERSION });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await q1(`select count(*)::int n from t_offer_serve where deal_id = $1 and arm = 'link' and order_public_id = $2`,
      [dS, o.pid])).n, 0);
  });

  test('R4: api v6 (frozen copy of the U1 handlers) still works on the schema after 022', async () => {
    await pool.query(`update t_partner_brand set categories = '{gifts}' where id = $1`, [B]);
    const pid = (await v6.handleIngest(rpc, { storeType: 'shopify', shopDomain: HOST, orderIdentifier: String(++seq) })).body.pid;
    const offers = await v6.handleOffers(rpc, new URLSearchParams({ pid }));
    assert.equal(offers.status, 200);
    assert.deepEqual(offers.body.offers.map((x) => x.dealId), [dS]);
    const c = await v6.handleClaim(rpc, { pid, dealId: dS, email: 'v6@example.com', name: '', consent: true });
    assert.equal(c.status, 200, JSON.stringify(c.body));
    assert.equal((await v6.handleClaim(rpc, { pid, email: 'v6@example.com', reveal: true })).status, 200);
    // A unique-code offer through v6 for an unverified order: no code (fn_claim_offer refuses it, M1).
    dU = await h.deal(pool, B, { codeMode: 'unique', currency: 'INR' });
    await h.uniqueCodes(pool, dU, ADV, ['FX-V6-0001']);
    const pid2 = (await v6.handleIngest(rpc, { storeType: 'shopify', shopDomain: HOST, orderIdentifier: String(++seq) })).body.pid;
    const u = await v6.handleClaim(rpc, { pid: pid2, dealId: dU, email: 'v6b@example.com', name: '', consent: true });
    assert.notEqual(u.status, 200);
    assert.equal((await q1(`select count(*)::int n from t_issued_code where status = 'assigned'`)).n, 0);
    // Both fn_record_serves_v2 shapes resolve (no ambiguity, nothing a running api calls was dropped).
    assert.equal((await rpc('fn_record_serves_v2', { p_pid: pid2, p_host_shop_id: H, p_deal_ids: [dS], p_arms: ['coupon'] })).length, 1);
    assert.equal((await rpc('fn_record_serves_v2', { p_pid: pid2, p_host_shop_id: H, p_deal_ids: [dS], p_arms: ['coupon'],
      p_excluded: [false] })).length, 1);
  });

  test('R5: a legacy brand with an off-domain website can still save other fields; changing the website needs its own store', async () => {
    await pool.query(`update t_partner_brand set website = 'https://legacy-other.example' where id = $1`, [B]);
    const r = await put({ name: 'FxAdv', website: 'https://legacy-other.example', supportEmail: 'hi@fx-adv.example.com', categories: ['fashion_apparel'] });
    assert.equal(r.error, undefined, JSON.stringify(r));
    assert.equal(r.website, 'https://legacy-other.example');
    assert.equal(r.supportEmail, 'hi@fx-adv.example.com');
    assert.equal(r.pendingReview, null);
    assert.equal((await put({ website: 'https://legacy-other.example/new' })).error, 'website_not_own_domain');
    assert.equal((await put({ website: `https://${ADV_PRIMARY}` })).pendingReview.fields.website, `https://${ADV_PRIMARY}`);
  });
});
