// Independent review of Update 2 (docs/v2/review/REVIEW_U2.md): attack tests written by the reviewer.
// Local Postgres only (same harness as supabase/functions/api/test). Never points at Supabase.
//
// Moved from docs/v2/review/tests/review_u2_attack.db.test.mjs into the api suite (scripts/test-all.sh runs it).
// Tests marked "(verified)" assert behaviour the reviewer found correct. The others were `todo` tests that proved a
// finding (H1 x2, M3, L1 to L4); they now pass with migration 022 and the fixes listed in REVIEW_U2.md. The two H1
// tests are adapted to the chosen fix (a held revision instead of the reviewer's "brand back to review"): the live
// brand keeps its approved values, the change waits for Shoperks, competitor rules see old AND new categories, and
// an off-domain website is refused.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, beforeEach, describe, test } from 'node:test';
import * as h from './helpers.mjs';
import { handleClaim, handleIngest } from '../lib/handlers.ts';
import { signUnsubToken, verifyUnsubToken } from '../../_shared/unsub.ts';
import { publicId } from '../../_shared/orders.ts';

const HOST = 'rv-host.myshopify.com';
const ADV_DOMAIN = 'rv-adv.myshopify.com';
const OTHER_DOMAIN = 'rv-other.myshopify.com';
let pool, rpc, H, ADV, OTHER, U, dU, U2, dU2;
let seq = 7_700_000;

before(async () => { const db = await h.setupDb(); pool = db.pool; rpc = db.rpc; });
after(async () => { await pool.end(); });
beforeEach(async () => {
  await h.reset(pool);
  await pool.query('truncate t_api_rate, t_email_suppression, t_email_outbox, t_order_refund restart identity cascade');
  H = await h.shop(pool, HOST, { categories: ['fashion_apparel'], currency: 'INR' });
  await h.verifyHost(pool, H);
  ADV = await h.shop(pool, ADV_DOMAIN, { categories: ['footwear'] });
  OTHER = await h.shop(pool, OTHER_DOMAIN, { categories: ['gifts'] });
  await pool.query(`update t_shop_install set is_advertiser = true, advertiser_enabled_at = now(),
                    granted_scopes = 'read_orders,write_discounts' where id = any($1)`, [[ADV, OTHER]]);
  U = await h.brand(pool, 'RvAdv', { categories: ['footwear'], shopId: ADV, website: 'https://rv-adv.example.com',
    storeIdentifier: ADV_DOMAIN });
  dU = await h.deal(pool, U, { codeMode: 'unique', currency: 'INR' });
  U2 = await h.brand(pool, 'RvOther', { categories: ['gifts'], shopId: OTHER, website: 'https://rv-other.example.com',
    storeIdentifier: OTHER_DOMAIN });
  dU2 = await h.deal(pool, U2, { codeMode: 'unique', currency: 'INR' });
});

async function order(shop = HOST) {
  const id = String(++seq);
  const pid = (await handleIngest(rpc, { storeType: 'shopify', shopDomain: shop, orderIdentifier: id })).body.pid;
  return { id, pid };
}
async function hostOrder(o, extra = {}) {
  await pool.query(`insert into t_host_order (shop_id, order_id, order_public_id, total_price, currency, order_created_at,
                    cancelled_at, financial_status) values ($1, $2, $3, 900, 'INR', now(), $4, $5)`,
  [H, o.id, o.pid, extra.cancelledAt ?? null, extra.financialStatus ?? 'paid']);
}
const claimV2 = (dealId, pid, email = 'buyer@example.com', o = {}) => rpc('fn_claim_offer_v2', {
  p_deal_id: dealId, p_pid: pid, p_host_shop_id: H, p_contact_hash: sha(email), p_email: email, p_name: '',
  p_consent_version: h.CONSENT_VERSION, p_reminder: o.reminder ?? false,
  p_reminder_version: o.reminder ? h.CONSENT_VERSION : null, p_require_verified: true,
});
const sha = (s) => createHash('sha256').update(s).digest('hex');
const one = (rows) => (Array.isArray(rows) ? rows[0] : rows);

describe('unique codes: verified host orders', () => {
  test('a pid with no host order never gets a unique code (verified)', async () => {
    await h.uniqueCodes(pool, dU, ADV, ['RVA-SP00000001']);
    const o = await order();
    const r = one(await claimV2(dU, o.pid));
    assert.equal(r.status, 'order_unverified');
    assert.equal(r.code, null);
  });

  test('another installed shop cannot verify the host pid: the pid embeds the sending shop (verified)', async () => {
    await h.uniqueCodes(pool, dU, ADV, ['RVA-SP00000002']);
    const o = await order();
    // OTHER sends an orders/create with the same numeric id: fn_order_apply is given the pid computed for OTHER.
    await rpc('fn_order_apply', { p_shop_domain: OTHER_DOMAIN, p_order: {
      id: o.id, pid: publicId('shopify', o.id, OTHER_DOMAIN), currency: 'INR', totalPrice: '10', financialStatus: 'paid',
      discountCodes: [], sp: null } });
    assert.equal(one(await claimV2(dU, o.pid)).status, 'order_unverified');
  });

  test('fn_order_apply derives the pid from (shop, id) and ignores a caller-supplied pid (fixed L4)', async () => {
    await h.uniqueCodes(pool, dU, ADV, ['RVA-SP00000003']);
    const o = await order();
    // Any caller of the RPC (service role) that passes the HOST pid under OTHER's domain verifies the host order.
    await rpc('fn_order_apply', { p_shop_domain: OTHER_DOMAIN, p_order: {
      id: '424242', pid: o.pid, currency: 'INR', totalPrice: '10', financialStatus: 'paid', discountCodes: [], sp: null } });
    const n = (await pool.query('select count(*)::int n from t_host_order where order_public_id = $1', [o.pid])).rows[0].n;
    assert.equal(n, 0, 'the SQL should recompute pid from p_shop_domain and id, not take it from the payload');
  });

  test('a cancelled or voided host order does not unlock a unique code (fixed M3)', async () => {
    await h.uniqueCodes(pool, dU, ADV, ['RVA-SP00000004']);
    const o = await order();
    await hostOrder(o, { cancelledAt: new Date().toISOString(), financialStatus: 'voided' });
    const r = one(await claimV2(dU, o.pid));
    assert.notEqual(r.status, 'ok', `cancelled order got code ${r.code}`);
  });

  test('20 parallel claims on one verified order: one allocation, one assigned code (verified)', async () => {
    await h.uniqueCodes(pool, dU, ADV, Array.from({ length: 20 }, (_, i) => `RVA-SPPAR${String(i).padStart(5, '0')}`));
    const o = await order();
    await hostOrder(o);
    const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => claimV2(dU, o.pid, `p${i}@example.com`)));
    const ok = rs.map(one).filter((r) => r.status === 'ok');
    assert.equal(ok.length, 1);
    const a = (await pool.query('select count(*)::int n from t_coupon_allocation where order_public_id = $1', [o.pid])).rows[0].n;
    const c = (await pool.query(`select count(*)::int n from t_issued_code where deal_id = $1 and status = 'assigned'`, [dU])).rows[0].n;
    assert.equal(a, 1);
    assert.equal(c, 1);
  });

  test('parallel claims of two different unique deals on one order: still one claim per order (verified)', async () => {
    await h.uniqueCodes(pool, dU, ADV, ['RVA-SPTWO00001']);
    await h.uniqueCodes(pool, dU2, OTHER, ['RVO-SPTWO00002']);
    const o = await order();
    await hostOrder(o);
    const rs = (await Promise.all([claimV2(dU, o.pid, 'x@example.com'), claimV2(dU2, o.pid, 'x@example.com')])).map(one);
    assert.equal(rs.filter((r) => r.status === 'ok').length, 1);
    const c = (await pool.query(`select count(*)::int n from t_issued_code where status = 'assigned'`)).rows[0].n;
    assert.equal(c, 1);
  });
});

describe('redemption matching and attribution', () => {
  async function claimed() {
    await h.uniqueCodes(pool, dU, ADV, [`RVA-SPRED${++seq}`]);
    const o = await order();
    await hostOrder(o);
    const r = one(await claimV2(dU, o.pid));
    assert.equal(r.status, 'ok');
    return { code: r.code, pid: o.pid };
  }
  const apply = (shop, o) => rpc('fn_order_apply', { p_shop_domain: shop, p_order: {
    pid: publicId('shopify', String(o.id), shop), currency: 'INR', totalPrice: String(o.total ?? 1000),
    financialStatus: o.fin ?? 'paid', cancelledAt: o.cancelledAt ?? null, discountCodes: o.codes ?? [], sp: o.sp ?? null,
    createdAt: o.createdAt ?? new Date().toISOString(), id: String(o.id) } });

  test('a Shoperks code used at the wrong store creates no redemption (verified)', async () => {
    const { code } = await claimed();
    await apply(OTHER_DOMAIN, { id: 55501, codes: [{ code, amount: '10' }] });
    const n = (await pool.query('select count(*)::int n from t_redemption')).rows[0].n;
    assert.equal(n, 0);
  });

  test('refund webhook before orders/create: the order ends reversed (verified)', async () => {
    const { code } = await claimed();
    await rpc('fn_refund_apply', { p_shop_domain: ADV_DOMAIN, p_order_id: 55502, p_refund_id: 9001, p_amount: 1000,
      p_created_at: null });
    await apply(ADV_DOMAIN, { id: 55502, codes: [{ code, amount: '10' }] });
    const [r] = (await pool.query('select status, reverse_reason from t_redemption where order_id = 55502')).rows;
    assert.equal(r.status, 'reversed');
    assert.equal(r.reverse_reason, 'refunded_full');
  });

  test('orders/paid after orders/cancelled never re-confirms (verified)', async () => {
    const { code } = await claimed();
    await apply(ADV_DOMAIN, { id: 55503, codes: [{ code }], cancelledAt: new Date().toISOString(), fin: 'voided' });
    await apply(ADV_DOMAIN, { id: 55503, codes: [{ code }], fin: 'paid' });
    const [r] = (await pool.query('select status from t_redemption where order_id = 55503')).rows;
    assert.equal(r.status, 'reversed');
  });

  test('a redeemed single-use code used again on a second order is not counted twice (verified)', async () => {
    const { code } = await claimed();
    await apply(ADV_DOMAIN, { id: 55504, codes: [{ code }] });
    await apply(ADV_DOMAIN, { id: 55505, codes: [{ code }] });
    const n = (await pool.query('select count(*)::int n from t_redemption')).rows[0].n;
    assert.equal(n, 1);
  });

  test('a serve token used on another brand\'s store is not attributed (verified)', async () => {
    const o = await order();
    const rows = await rpc('fn_record_serves_v2', { p_pid: o.pid, p_host_shop_id: H, p_deal_ids: [dU], p_arms: ['coupon'] });
    const token = rows[0].ref_token;
    await apply(OTHER_DOMAIN, { id: 55506, sp: token });
    const n = (await pool.query('select count(*)::int n from t_attributed_order')).rows[0].n;
    assert.equal(n, 0);
  });

  test('lift counts: Q is the sum of squared per-serve revenue when one token brings two orders (fixed L3)', async () => {
      const o = await order();
      const rows = await rpc('fn_record_serves_v2', { p_pid: o.pid, p_host_shop_id: H, p_deal_ids: [dU], p_arms: ['coupon'] });
      const token = rows[0].ref_token;
      await apply(ADV_DOMAIN, { id: 55507, sp: token, total: 100 });
      await apply(ADV_DOMAIN, { id: 55508, sp: token, total: 100 });
      const today = new Date().toISOString().slice(0, 10);
      const [c] = await rpc('fn_lift_counts', { p_deal_id: dU, p_from: today, p_to: today });
      assert.equal(Number(c.orders_token), 1);           // one converting serve
      assert.equal(Number(c.gmv_token), 200);            // S counts both orders
      // Per-serve revenue is 200, so Q must be 200^2 = 40000; the SQL sums 100^2 + 100^2 = 20000 (variance too small).
      assert.equal(Number(c.gmv_token_sq), 40000);
    });
});

describe('code pool', () => {
  test('a retried import never marks an "already taken" code available before the owner check (fixed L2)', async () => {
      const coh = (await pool.query(`insert into t_discount_cohort (deal_id, cohort_no, serve_from, serve_until,
          code_expires_at, status, shopify_discount_gid) values ($1, 1, now() - interval '1 day', now() + interval '6 days',
          now() + interval '27 days', 'live', 'gid://shopify/DiscountCodeNode/1') returning id`, [dU])).rows[0].id;
      const [job] = await rpc('fn_code_import_create', { p_cohort_id: coh, p_codes: ['RVA-SPTAKEN01'] });
      await rpc('fn_code_import_started', { p_job_id: job.job_id, p_bulk_gid: 'gid://shopify/DiscountRedeemCodeBulkCreation/1' });
      await rpc('fn_code_import_started', { p_job_id: job.job_id, p_bulk_gid: 'gid://shopify/DiscountRedeemCodeBulkCreation/2' });
      await rpc('fn_code_import_finish', { p_job_id: job.job_id,
        p_results: JSON.stringify([{ code: 'RVA-SPTAKEN01', gid: null, error: 'Code has already been taken' }]) });
      const [c] = (await pool.query(`select status from t_issued_code where code = 'RVA-SPTAKEN01'`)).rows;
      assert.notEqual(c.status, 'available', 'should be looked up on this cohort discount before it is handed out');
    });
});

describe('advertiser brand changes after approval', () => {
  test('changing categories of an approved brand waits for review; competitor rules see old AND new (fixed H1)', async () => {
    // Competitor safety depends on the brand's self-declared categories. An approved apparel brand that switches
    // to "footwear" must not leave the same-category tier at apparel hosts without a human check.
    await pool.query(`update t_partner_brand set categories = '{fashion_apparel}' where id = $1`, [U]);
    const r = await rpc('fn_advertiser_brand_put', { p_shop_id: ADV, p_patch: { categories: ['footwear'] } });
    assert.equal(r.error, undefined);
    assert.deepEqual(r.pendingReview.fields, { categories: ['footwear'] });
    const [b] = (await pool.query('select review_status, categories from t_partner_brand where id = $1', [U])).rows;
    assert.deepEqual(b.categories, ['fashion_apparel'], 'live categories keep the approved value');
    assert.equal(b.review_status, 'approved');
    const [c] = (await pool.query('select fn_brand_competitor_categories($1) c', [U])).rows;
    assert.deepEqual(c.c, ['fashion_apparel', 'footwear']);
  });

  test('an approved brand cannot point its website at an unrelated site (fixed H1)', async () => {
    const r = await rpc('fn_advertiser_brand_put', { p_shop_id: ADV, p_patch: { website: 'https://unrelated-site.example.net/landing' } });
    assert.equal(r.error, 'website_not_own_domain');
    const [b] = (await pool.query('select review_status, website from t_partner_brand where id = $1', [U])).rows;
    assert.equal(b.website, 'https://rv-adv.example.com');
    assert.equal(b.review_status, 'approved');
    const n = (await pool.query('select count(*)::int n from t_brand_revision')).rows[0].n;
    assert.equal(n, 0);
  });
});

describe('email and unsubscribe', () => {
  test('no outbox row without reminder consent; exactly one with it, even after expiry updates (verified)', async () => {
    await h.uniqueCodes(pool, dU, ADV, ['RVA-SPMAIL0001', 'RVA-SPMAIL0002']);
    const a = await order(); await hostOrder(a);
    const b = await order(); await hostOrder(b);
    assert.equal(one(await claimV2(dU, a.pid, 'no@example.com')).status, 'ok');
    assert.equal(one(await claimV2(dU, b.pid, 'yes@example.com', { reminder: true })).status, 'ok');
    await pool.query(`update t_coupon_allocation set expires_at = expires_at + interval '1 day' where order_public_id = $1`, [b.pid]);
    const rows = (await pool.query(`select a.order_public_id from t_email_outbox o join t_coupon_allocation a on a.id = o.allocation_id`)).rows;
    assert.deepEqual(rows.map((r) => r.order_public_id), [b.pid]);
  });

  test('reminder consent without its version is refused by /claim (verified)', async () => {
    const o = await order();
    const r = await handleClaim(rpc, { pid: o.pid, dealId: dU, email: 'a@example.com', name: '', consent: true,
      consentVersion: h.CONSENT_VERSION, reminder: true });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, 'consent_version_unknown');
  });

  test('unsubscribe tokens: forged or other-secret tokens fail (verified)', async () => {
    const hash = sha('buyer@example.com');
    const t = await signUnsubToken('secret-A', hash);
    assert.equal(await verifyUnsubToken('secret-A', t), hash);
    assert.equal(await verifyUnsubToken('secret-B', t), null);
    const [p, mac] = t.split('.');
    const flipped = mac.slice(0, -1) + (mac.endsWith('A') ? 'B' : 'A');
    assert.equal(await verifyUnsubToken('secret-A', `${p}.${flipped}`), null);
    assert.equal(await verifyUnsubToken(undefined, t), null);
  });

  test('the unsubscribe URL does not carry the SHA-256 of the email (fixed L1)', async () => {
    const email = 'buyer@example.com';
    const t = await signUnsubToken('secret-A', sha(email));
    const first = Buffer.from(t.split('.')[0], 'base64url').toString('hex');
    // Anyone who sees the link (mail scanners, logs, forwarded mail) can confirm a guessed address offline.
    assert.notEqual(first, sha(email));
  });
});
