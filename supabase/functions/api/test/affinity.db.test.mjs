// WP17 targeting layer 1 against a local Postgres built from the final migrations (019 included), through the
// real handlers (handleIngest -> handleOffers / handleClaim) and the merchant view (fn_host_brand_context +
// hostBrandList, what GET /api/admin/host/brands runs). SCOPE_U2 4.5 fixtures: host H {fashion_apparel},
// brands F {footwear} (seeded affinity 3), K {kitchen_dining} (no row), S {fashion_apparel}, all INR.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { handleClaim, handleIngest, handleOffers } from '../lib/handlers.ts';
import { hostBrandList } from '../lib/selection.ts';
import { MIGRATIONS_DIR } from '../../../tests/lib/pg.ts';
import * as h from './helpers.mjs';

const HOST = 'host-fashion.myshopify.com';
const M019 = '20261128000019_u2_targeting_context.sql';
let pool, rpc;
let H, F, K, S, dF, dK, dS;

before(async () => { ({ pool, rpc } = await h.setupDb()); });
after(async () => { await pool.end(); });

let orderSeq = 5000;
async function order(o = {}) {
  const body = { storeType: 'shopify', shopDomain: o.shop ?? HOST, orderIdentifier: String(o.id ?? ++orderSeq) };
  if (o.amount !== undefined) body.amount = o.amount;
  if (o.currency !== undefined) body.currency = o.currency;
  const r = await handleIngest(rpc, body);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  if (o.verified !== undefined) {
    await pool.query(`insert into t_host_order (shop_id, order_id, order_public_id, total_price, currency, order_created_at)
                      values ($1, $2, $3, $4, 'INR', now())`, [H, Number(body.orderIdentifier), r.body.pid, o.verified]);
  }
  return r.body.pid;
}
async function offers(pid) {
  const r = await handleOffers(rpc, new URLSearchParams({ pid }));
  assert.equal(r.status, 200);
  return r.body;
}
const ids = (body) => body.offers.map((o) => o.dealId);
const brandsView = async () => hostBrandList(await rpc('fn_host_brand_context', { p_shop_id: H }));

beforeEach(async () => {
  await h.reset(pool);
  H = await h.shop(pool, HOST, { categories: ['fashion_apparel'] });
  F = await h.brand(pool, 'Footy', { categories: ['footwear'] });
  K = await h.brand(pool, 'Kitchy', { categories: ['kitchen_dining'] });
  S = await h.brand(pool, 'Shirty', { categories: ['fashion_apparel'] });
  dF = await h.deal(pool, F, { currency: 'INR' });
  dK = await h.deal(pool, K, { currency: 'INR' });
  dS = await h.deal(pool, S, { currency: 'INR' });
});

describe('migration 019 data', () => {
  test('affinity table: 77 hand-written seed rows, directional, weights 1..3', async () => {
    const r = await pool.query('select count(*)::int n, min(weight) lo, max(weight) hi from t_category_affinity');
    assert.deepEqual(r.rows[0], { n: 77, lo: 1, hi: 3 });
    const w = await pool.query(`select weight from t_category_affinity where host_category = 'fashion_apparel' and brand_category = 'footwear'`);
    assert.equal(w.rows[0].weight, 3);
  });

  test('19 (DB). a same-category affinity row cannot exist; weights outside 1..3 and unknown categories are refused', async () => {
    await assert.rejects(pool.query(`insert into t_category_affinity values ('fashion_apparel','fashion_apparel',3)`), /check/);
    await assert.rejects(pool.query(`insert into t_category_affinity values ('pets','gifts',4)`), /check/);
    await assert.rejects(pool.query(`insert into t_category_affinity values ('pets','gifts',0)`), /check/);
    await assert.rejects(pool.query(`insert into t_category_affinity values ('pets','no_such_cat',1)`), /foreign key/);
  });

  test('founder edits survive a re-apply of 019 (seed only fills an empty table); updated_at moves on edit', async () => {
    await pool.query(`delete from t_category_affinity where host_category = 'fashion_apparel' and brand_category = 'bags_luggage'`);
    const before = (await pool.query(`select updated_at from t_category_affinity where host_category = 'fashion_apparel' and brand_category = 'footwear'`)).rows[0].updated_at;
    await pool.query(`update t_category_affinity set weight = 1 where host_category = 'fashion_apparel' and brand_category = 'footwear'`);
    await pool.query(readFileSync(join(MIGRATIONS_DIR, M019), 'utf8'));
    await pool.query(readFileSync(join(MIGRATIONS_DIR, M019), 'utf8'));
    const rows = (await pool.query(`select brand_category, weight, updated_at from t_category_affinity where host_category = 'fashion_apparel'`)).rows;
    assert.ok(!rows.some((r) => r.brand_category === 'bags_luggage'), 'deleted row stays deleted');
    const fw = rows.find((r) => r.brand_category === 'footwear');
    assert.equal(fw.weight, 1);
    assert.ok(fw.updated_at > before);
    assert.equal((await pool.query('select count(*)::int n from t_category_affinity')).rows[0].n, 76);
  });

  test('discount guidance ships empty; a row needs a name, an https source and a date; fn_discount_guidance filters', async () => {
    assert.deepEqual(await rpc('fn_discount_guidance', { p_categories: ['footwear'] }), []);
    await assert.rejects(pool.query(`insert into t_discount_guidance (category, unit, typical_min, typical_max, source_name, source_url, as_of)
                                     values ('footwear','percent',10,20,'Some report','http://x.example', '2026-01-01')`), /check/);
    await assert.rejects(pool.query(`insert into t_discount_guidance (category, unit, typical_min, typical_max, source_name, as_of)
                                     values ('footwear','percent',10,20,'Some report', '2026-01-01')`), /null/);
    await assert.rejects(pool.query(`insert into t_discount_guidance (category, unit, typical_min, typical_max, source_name, source_url, as_of)
                                     values ('footwear','percent',10,120,'Some report','https://x.example', '2026-01-01')`), /check/);
    await pool.query(`insert into t_discount_guidance (category, unit, typical_min, typical_max, source_name, source_url, as_of) values
      ('footwear','percent',10,20,'Footwear report','https://a.example/r', '2026-01-01'),
      (null,'percent',5,15,'General report','https://b.example/r', '2026-02-01'),
      ('pets','percent',5,10,'Pets report','https://c.example/r', '2026-03-01')`);
    const rows = await rpc('fn_discount_guidance', { p_categories: ['footwear'] });
    assert.deepEqual(rows.map((r) => r.sourceName), ['Footwear report', 'General report']);
    assert.deepEqual(Object.keys(rows[0]).sort(), ['asOf', 'category', 'note', 'sourceName', 'sourceUrl', 'typicalMax', 'typicalMin', 'unit']);
    await pool.query('truncate t_discount_guidance');
  });

  test('fn_host_context_u2: affinity map, flags, config, canVerifyOrders from granted scopes, U2 deal fields', async () => {
    const c = await rpc('fn_host_context_u2', { p_host_id: H });
    assert.deepEqual(c.affinity, { footwear: 3, bags_luggage: 3, jewelry_watches: 2, eyewear: 2, fragrance: 2,
      grooming_personal_care: 1, beauty_makeup: 1 });
    assert.equal(c.flags.targeting_affinity, true);
    assert.equal(c.config.price_band.low_upto, 6);
    assert.equal(c.host.canVerifyOrders, false);
    for (const [scopes, want] of [['read_orders', true], ['write_discounts,read_orders', true], ['write_orders', true],
      ['read_orders_x,write_discounts', false], ['', false]]) {
      await h.verifyHost(pool, H, scopes);
      assert.equal((await rpc('fn_host_context_u2', { p_host_id: H })).host.canVerifyOrders, want, scopes);
    }
    await pool.query(`update t_partner_deal set redeem_min_subtotal = 999, discount_type = 'percentage', discount_value = 15 where id = $1`, [dF]);
    const f = (await rpc('fn_host_context_u2', { p_host_id: H })).candidates.find((x) => x.dealId === dF);
    assert.equal(Number(f.redeemMinSubtotal), 999);
    assert.equal(f.discountType, 'percentage');
    assert.equal(Number(f.discountValue), 15);
    assert.equal(f.brand.learningConsent, false);
    assert.equal(typeof f.liftTest, 'boolean');
    // a host in no affinity row and an unknown host
    const lone = await h.shop(pool, 'lone.myshopify.com', { categories: ['other'] });
    assert.deepEqual((await rpc('fn_host_context_u2', { p_host_id: lone })).affinity, {});
    assert.equal((await rpc('fn_host_context_u2', { p_host_id: 987654 })).host, null);
  });
});

describe('targeting through /offers (SCOPE_U2 4.5)', () => {
  test('17. F (affinity 3) above K for every order; S hidden (same category)', async () => {
    for (let i = 0; i < 30; i++) {
      const r = await offers(await order());
      assert.deepEqual(ids(r), [dF, dK]);
    }
  });

  test('founder edit: deleting the affinity row takes effect on the next /offers (rotation is back)', async () => {
    await pool.query(`delete from t_category_affinity where host_category = 'fashion_apparel' and brand_category = 'footwear'`);
    const seen = new Set();
    for (let i = 0; i < 40; i++) seen.add(ids(await offers(await order()))[0]);
    assert.deepEqual(seen, new Set([dF, dK]));
  });

  test('18/19. hides win over boosts: blocked category, blocked brand; same category opt-in ranks last', async () => {
    await h.blockCategory(pool, H, 'footwear');
    assert.deepEqual(ids(await offers(await order())), [dK]);
    await pool.query('truncate t_host_category_block');
    await h.rule(pool, H, F, 'block');
    assert.deepEqual(ids(await offers(await order())), [dK]);
    await pool.query('truncate t_host_brand_rule');
    await h.settings(pool, H, { allowSameCategory: true });
    await h.stats(pool, dS, S, { serves: 1000, claims: 800 });
    for (let i = 0; i < 10; i++) assert.deepEqual(ids(await offers(await order())), [dF, dK, dS]);
  });

  test('20. manual approval: affinity does not bypass not_approved', async () => {
    await h.settings(pool, H, { approvalMode: 'manual' });
    await h.rule(pool, H, K, 'allow');
    assert.deepEqual(ids(await offers(await order())), [dK]);
  });

  test('21/22. price band with a verified INR 800 order: min 5,000 hidden (and claim refused); min 3,000 ranks below K', async () => {
    await pool.query('update t_partner_deal set redeem_min_subtotal = 5000 where id = $1', [dF]);
    let pid = await order({ verified: 800 });
    assert.deepEqual(ids(await offers(pid)), [dK]);
    const c = await handleClaim(rpc, { dealId: dF, pid, email: 'a@b.co', consent: true });
    assert.equal(c.status, 409);
    assert.equal(c.body.error, 'not_available');
    await pool.query('update t_partner_deal set redeem_min_subtotal = 3000 where id = $1', [dF]);
    for (let i = 0; i < 20; i++) assert.deepEqual(ids(await offers(await order({ verified: 800 }))), [dK, dF]);
    // the verified amount wins over a (forged) URL amount
    pid = await order({ amount: 100000, currency: 'INR', verified: 800 });
    assert.deepEqual(ids(await offers(pid)), [dK, dF]);
  });

  test('23. unknown amount: the price band has no effect; URL amount is used when there is no verified order', async () => {
    await pool.query('update t_partner_deal set redeem_min_subtotal = 5000 where id = $1', [dF]);
    assert.deepEqual(ids(await offers(await order())), [dF, dK]);
    assert.deepEqual(ids(await offers(await order({ amount: 800, currency: 'INR' }))), [dK]);
  });

  test('24. USD deal on an INR order: currency_mismatch first (deal never shown)', async () => {
    await pool.query(`update t_partner_deal set redeem_min_subtotal = 5000, currency = 'USD' where id = $1`, [dF]);
    assert.deepEqual(ids(await offers(await order({ verified: 800 }))), [dK]);
    assert.deepEqual(ids(await offers(await order())), [dK]);
  });

  test('25/26/27. unique deals: need read_orders, codes and 14+ days; shared deals keep working', async () => {
    const adv = await h.shop(pool, 'footy-adv.myshopify.com', { categories: ['footwear'] });
    await h.uniqueCodes(pool, dF, adv, ['FOOTY-1', 'FOOTY-2'], { expiresInDays: 25 });
    // 27: host without read_orders
    assert.deepEqual(ids(await offers(await order())), [dK]);
    await h.verifyHost(pool, H);
    let r = await offers(await order());
    assert.deepEqual(ids(r), [dF, dK]);
    assert.ok(Date.parse(r.offers[0].expiresAt) > Date.now() + 14 * 86400000);
    // 25: shared deal valid 10 days hidden (rule is 14 days now, was 3)
    await pool.query(`update t_partner_deal set valid_till = now() + interval '10 days' where id = $1`, [dK]);
    r = await offers(await order());
    assert.deepEqual(ids(r), [dF]);
    // 26 / 8: no available code -> hidden
    await pool.query(`update t_issued_code set status = 'void'`);
    r = await offers(await order());
    assert.deepEqual(r.offers, []);
    assert.equal(r.reason, 'no_eligible');
  });

  test('31. flags in t_feature_flag: affinity off -> rotation again; price band off -> min 5,000 deal shown', async () => {
    await h.flag(pool, 'targeting_affinity', false);
    const seen = new Set();
    for (let i = 0; i < 40; i++) seen.add(ids(await offers(await order()))[0]);
    assert.deepEqual(seen, new Set([dF, dK]));
    await pool.query('update t_partner_deal set redeem_min_subtotal = 5000 where id = $1', [dF]);
    await h.flag(pool, 'targeting_price_band', false);
    assert.deepEqual(new Set(ids(await offers(await order({ verified: 800 })))), new Set([dF, dK]));
  });

  test('config in t_targeting_config: validity rule and price band thresholds are founder-editable', async () => {
    await pool.query(`update t_partner_deal set valid_till = now() + interval '10 days' where id = $1`, [dK]);
    assert.deepEqual(ids(await offers(await order())), [dF]);
    await pool.query(`update t_targeting_config set value = jsonb_set(value, '{min_days_left_to_serve}', '7') where key = 'validity'`);
    assert.deepEqual(ids(await offers(await order())), [dF, dK]);
    await pool.query('update t_partner_deal set redeem_min_subtotal = 4000 where id = $1', [dF]); // r = 5
    assert.deepEqual(ids(await offers(await order({ verified: 800 }))), [dK, dF]);
    await pool.query(`update t_targeting_config set value = jsonb_set(value, '{low_upto}', '4') where key = 'price_band'`);
    assert.deepEqual(ids(await offers(await order({ verified: 800 }))), [dK]);
  });

  test('33. same pid twice: identical response and identical serve rows', async () => {
    const pid = await order({ verified: 800 });
    const r1 = await offers(pid);
    const s1 = (await pool.query('select deal_id, position, served_at from t_offer_serve where order_public_id = $1 order by deal_id', [pid])).rows;
    const r2 = await offers(pid);
    const s2 = (await pool.query('select deal_id, position, served_at from t_offer_serve where order_public_id = $1 order by deal_id', [pid])).rows;
    assert.deepEqual(r2, r1);
    assert.deepEqual(s2, s1);
  });

  test('response shape: discount, expiresAt, validityDays, mode (no stats, no consent, no code)', async () => {
    await pool.query(`update t_partner_deal set redeem_min_subtotal = 999, discount_type = 'fixed_amount', discount_value = 300 where id = $1`, [dF]);
    const r = await offers(await order());
    const f = r.offers.find((o) => o.dealId === dF);
    assert.deepEqual(f.discount, { type: 'fixed_amount', value: 300, minSubtotal: 999, currency: 'INR' });
    assert.equal(f.mode, 'coupon');
    assert.equal(f.validityDays, null, 'shared deal');
    assert.equal(f.expiresAt, f.validTill);
    assert.ok(Date.parse(f.expiresAt) > Date.now());
    assert.doesNotMatch(JSON.stringify(r), /stats|learningConsent|CODE/);
  });

  test('host with no categories sees nothing even though affinity rows exist for every category', async () => {
    await pool.query(`update t_shop_install set categories = '{}' where id = $1`, [H]);
    const r = await offers(await order());
    assert.deepEqual(r.offers, []);
    assert.equal(r.reason, 'host_no_category');
  });
});

describe('32. /host/brands agrees with /offers (order with amount unknown)', () => {
  test('visible in dashboard == served, across host controls, unique deals, validity and price band', async () => {
    const adv = await h.shop(pool, 'eye-adv.myshopify.com', { categories: ['eyewear'] });
    const E = await h.brand(pool, 'Eyes', { categories: ['eyewear'] });
    const dE = await h.deal(pool, E, { currency: 'INR' });
    await h.uniqueCodes(pool, dE, adv, ['EYE-1'], { expiresInDays: 25 });
    const B = await h.brand(pool, 'Baggy', { categories: ['bags_luggage'] });
    await h.deal(pool, B, { currency: 'INR', redeemMinSubtotal: 50000 });
    const T = await h.brand(pool, 'Toys', { categories: ['toys_games'] });
    await h.deal(pool, T, { currency: 'INR', validTill: new Date(Date.now() + 10 * 86400000) });
    const U = await h.brand(pool, 'Dollar', { categories: ['electronics'] });
    await h.deal(pool, U, { currency: 'USD' });

    const steps = [
      async () => {},
      async () => h.verifyHost(pool, H),
      async () => h.settings(pool, H, { allowSameCategory: true, maxOffers: 5 }),
      async () => h.rule(pool, H, F, 'block'),
      async () => h.blockCategory(pool, H, 'bags_luggage'),
      async () => h.settings(pool, H, { allowSameCategory: true, approvalMode: 'manual', maxOffers: 5 }),
      async () => h.rule(pool, H, E, 'allow'),
      async () => h.flag(pool, 'targeting_price_band', false),
      async () => pool.query(`update t_targeting_config set value = jsonb_set(value, '{min_days_left_to_serve}', '7') where key = 'validity'`),
      async () => pool.query(`update t_shop_install set categories = '{}' where id = $1`, [H]),
    ];
    for (const [i, step] of steps.entries()) {
      await step();
      const view = await brandsView();
      const visible = view.filter((b) => b.visible).map((b) => Number(b.brandId)).sort((a, b) => a - b);
      const served = (await offers(await order())).offers.map((o) => o.brand.id).sort((a, b) => a - b);
      assert.deepEqual(visible, served, `step ${i}`);
      if (i === 0) {
        const reasons = Object.fromEntries(view.map((b) => [b.name, b.reason ?? null]));
        assert.equal(reasons.Baggy, null, 'price band never applies in the dashboard (amount unknown)');
        assert.equal(reasons.Eyes, 'no_live_offer', 'unique deal on a host without read_orders');
        assert.equal(reasons.Toys, 'no_live_offer', '10 days left < 14');
        assert.equal(reasons.Dollar, 'currency_mismatch');
        assert.equal(reasons.Shirty, 'same_category');
      }
    }
  });
});

// Migration 019 reads 014/015/016 objects at run time. This applies their DRAFTS (only the ones not yet
// finalized into supabase/migrations/) on top of the test DB and checks the U2 values flow through.
// Runs last: it changes the schema of this file's database (each test file rebuilds its own).
describe('019 with the 014 to 016 schema present', () => {
  const DRAFT_DIR = join(MIGRATIONS_DIR, '..', 'migrations_v2_draft_u2');
  const wanted = ['_u2_advertiser_terms.sql', '_u2_discount_cohorts.sql', '_u2_attribution_lift.sql'];
  const drafts = wanted.map((suffix) => ['20261128000014', '20261128000015', '20261128000016'].map((n) => `${n}${suffix}`))
    .flat().filter((f) => existsSync(join(DRAFT_DIR, f)) && !existsSync(join(MIGRATIONS_DIR, f)));

  test("cohort expiry and stock, learning consent and stored arms reach the selector", async (t) => {
    for (const f of drafts.sort()) await pool.query(readFileSync(join(DRAFT_DIR, f), 'utf8'));
    const present = (await pool.query(`select to_regprocedure('public.fn_current_cohort(bigint)') c,
                                              to_regprocedure('public.fn_legal_active(bigint,text,text)') l`)).rows[0];
    if (!present.c || !present.l) { t.skip("014/015 not available"); return; }
    await h.reset(pool);
    H = await h.shop(pool, HOST, { categories: ['fashion_apparel'] });
    await h.verifyHost(pool, H);
    const adv = await h.shop(pool, 'footy-adv.myshopify.com', { categories: ['footwear'] });
    F = await h.brand(pool, 'Footy', { categories: ['footwear'], shopId: adv });
    dF = await h.deal(pool, F, { currency: 'INR' });
    // no live cohort yet: no_codes even with a far valid_till on the deal
    await pool.query(`update t_partner_deal set code_mode = 'unique' where id = $1`, [dF]);
    let c = await rpc('fn_host_context_u2', { p_host_id: H });
    assert.equal(c.candidates[0].validTill, null);
    assert.deepEqual((await offers(await order())).offers, []);
    // a live cohort expiring in 22 days with 2 codes
    await h.uniqueCodes(pool, dF, adv, ['C-1', 'C-2'], { expiresInDays: 22 });
    c = await rpc('fn_host_context_u2', { p_host_id: H });
    assert.equal(c.candidates[0].availableCodes, 2);
    const exp = Date.parse(c.candidates[0].validTill);
    assert.ok(exp > Date.now() + 21 * 86400000 && exp < Date.now() + 23 * 86400000);
    assert.equal(typeof c.candidates[0].validityDays, 'number');
    const pid = await order();
    const r = await offers(pid);
    assert.deepEqual(ids(r), [dF]);
    assert.equal(Date.parse(r.offers[0].expiresAt), exp);
    assert.equal(r.offers[0].validityDays, c.candidates[0].validityDays);
    // learning consent (read by the WP20 hook)
    await pool.query(`insert into t_legal_doc (doc, version, text_sha256, url) values ('advertiser_learning_consent', '2026-11-28', $1, 'https://x.example/l')
                      on conflict do nothing`, ['a'.repeat(64)]);
    await rpc('fn_legal_accept', { p_shop_id: adv, p_doc: 'advertiser_learning_consent', p_version: '2026-11-28', p_user: '42' });
    assert.equal((await rpc('fn_host_context_u2', { p_host_id: H })).candidates[0].brand.learningConsent, true);
    await rpc('fn_legal_revoke', { p_shop_id: adv, p_doc: 'advertiser_learning_consent', p_user: '42' });
    assert.equal((await rpc('fn_host_context_u2', { p_host_id: H })).candidates[0].brand.learningConsent, false);
    // stored arms for this order
    const ctx = await rpc('fn_offer_context', { p_pid: pid });
    assert.deepEqual(ctx.serveArms, { [dF]: 'coupon' });
  });
});
