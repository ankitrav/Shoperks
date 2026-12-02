// Pure unit tests for lib/selection.ts (no database). DB-level 7.1 cases live in offers.db.test.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  effectiveSettings, evaluateDeal, hasValidCategories, hash32, hostBrandList, isDealClaimable, publicClaimed, score,
  selectOffers, U1_SCORE,
} from '../lib/selection.ts';

const NOW = '2026-12-01T00:00:00.000Z';
const day = (n) => new Date(Date.parse(NOW) + n * 86400000).toISOString();
let seq = 0;
function cand(brandId, cats, o = {}) {
  seq++;
  return {
    dealId: o.dealId ?? seq, brandId, title: `t${seq}`, description: '', image: '', category: null,
    isActive: true, status: 'live', startTime: day(-1), endTime: day(30), validTill: day(60),
    allocatedCount: 0, maxAllocations: 100, minOrderAmount: 0, codeMode: 'shared', availableCodes: 0, currency: null,
    brand: { id: brandId, name: `b${brandId}`, tagline: null, logo: '', website: 'https://b.example', isActive: true,
      reviewStatus: 'approved', categories: cats, isDemo: false, shopId: null, storeIdentifier: null,
      advertiserInstalled: true, budgetOk: true, ...(o.brand ?? {}) },
    stats: { serves30d: 0, claims30d: 0, claims90d: 0, redemptions90d: 0, serves24h: 0, ...(o.stats ?? {}) },
    ...Object.fromEntries(Object.entries(o).filter(([k]) => !['brand', 'stats', 'dealId'].includes(k))),
  };
}
function ctx(candidates, o = {}) {
  return {
    now: NOW,
    order: { pid: o.pid ?? 'pid-1', shop: 'h.myshopify.com', orderId: '1', amount: o.amount ?? null, currency: o.currency ?? null },
    host: { id: 1, domain: 'h.myshopify.com', uninstalledAt: null, categories: ['beauty_skincare'], isDevStore: false, ...(o.host ?? {}) },
    settings: o.settings ?? null, blockedCategories: o.blocked ?? [], rules: o.rules ?? {},
    hostOrder: o.hostOrder ?? null, claimed: o.claimed ?? null, candidates,
  };
}

test('hash32 is FNV-1a and deterministic', () => {
  assert.equal(hash32(''), 0x811c9dc5);
  assert.equal(hash32('a'), 0xe40c292c);
  assert.equal(hash32('pid:1'), hash32('pid:1'));
});

test('score: Bayesian prior, exploration floor and jitter bounds (U2 neutral redeem term 0.25)', () => {
  const fresh = cand(1, ['gifts']);
  const s = score(fresh, 'p');
  assert.ok(s >= 0.05 * 0.75 * 0.85 - 1e-12 && s <= 0.05 * 0.75 * 1.15 + 1e-12);
  const mature = cand(2, ['gifts'], { stats: { serves30d: 1000, claims30d: 20 } });
  assert.ok(score(mature, 'p') < (21 / 1020) * 0.75 * 1.15 + 1e-9);
  // The deprecated options object is ignored (the redeem term is per brand since U2).
  assert.equal(score(mature, 'p', { useRedeemRate: true }), score(mature, 'p', U1_SCORE));
});

test('settings defaults and clamping', () => {
  assert.deepEqual(effectiveSettings(null), { offersEnabled: true, allowSameCategory: false, approvalMode: 'auto', maxOffers: 5 });
  assert.equal(effectiveSettings({ maxOffers: 99 }).maxOffers, 12);
});

test('reasons for every exclusion rule', () => {
  const s = effectiveSettings(null);
  const r = (c, o) => evaluateDeal(c, ctx([c], o), effectiveSettings(o?.settings)).reason;
  assert.equal(r(cand(1, ['gifts'], { status: 'paused' })), 'not_live');
  assert.equal(r(cand(1, ['gifts'], { brand: { reviewStatus: 'pending' } })), 'brand_not_approved');
  assert.equal(r(cand(1, ['gifts'], { startTime: day(1) })), 'not_started');
  assert.equal(r(cand(1, ['gifts'], { endTime: day(-1) })), 'ended');
  assert.equal(r(cand(1, ['gifts'], { validTill: day(13) })), 'valid_till_soon');
  assert.equal(r(cand(1, ['gifts'], { allocatedCount: 100 })), 'sold_out');
  assert.equal(r(cand(1, ['gifts'], { codeMode: 'unique', availableCodes: 0 })), 'no_codes');
  assert.equal(r(cand(1, ['gifts'], { brand: { shopId: 1 } })), 'own_brand');
  assert.equal(r(cand(1, ['gifts'], { brand: { shopId: 5, advertiserInstalled: false } })), 'advertiser_uninstalled');
  assert.equal(r(cand(1, ['gifts'], { brand: { budgetOk: false } })), 'budget');
  assert.equal(r(cand(1, ['gifts'], { brand: { isDemo: true } })), 'demo');
  assert.equal(r(cand(1, ['gifts'], { brand: { isDemo: true } }), { host: { isDevStore: true } }), null);
  assert.equal(r(cand(1, ['gifts'], { brand: { website: 'http://x' } })), 'no_website');
  assert.equal(r(cand(1, ['gifts']), { rules: { 1: 'block' } }), 'blocked_brand');
  assert.equal(r(cand(1, ['gifts']), { settings: { approvalMode: 'manual' } }), 'not_approved');
  assert.equal(r(cand(1, ['gifts']), { blocked: ['gifts'] }), 'blocked_category');
  assert.equal(r(cand(1, ['gifts'], { currency: 'USD' }), { currency: 'INR', amount: 10 }), 'currency_mismatch');
  assert.equal(r(cand(1, ['gifts'], { minOrderAmount: 500 }), { amount: 499 }), 'below_min_order');
  assert.equal(r(cand(1, ['beauty_skincare'])), 'same_category');
  assert.equal(r(cand(1, [])), 'uncategorised');
  assert.equal(s.offersEnabled, true);
});

test('host order (U2) overrides URL amount', () => {
  const c = cand(1, ['gifts'], { minOrderAmount: 500 });
  const x = ctx([c], { amount: 9999, hostOrder: { totalPrice: 100, currency: 'INR' } });
  assert.equal(evaluateDeal(c, x, effectiveSettings(null)).reason, 'below_min_order');
});

test('unknown amount never filters on min order', () => {
  const c = cand(1, ['gifts'], { minOrderAmount: 500 });
  assert.equal(evaluateDeal(c, ctx([c]), effectiveSettings(null)).reason, null);
});

test('same-category opt-in is always last; brand dedupe keeps the best deal', () => {
  const same = cand(10, ['beauty_skincare'], { stats: { serves30d: 1000, claims30d: 900 } });
  const a1 = cand(11, ['gifts'], { stats: { serves30d: 1000, claims30d: 1 } });
  const a2 = cand(11, ['gifts'], { stats: { serves30d: 1000, claims30d: 100 } });
  const res = selectOffers(ctx([same, a1, a2], { settings: { allowSameCategory: true } }));
  assert.deepEqual(res.offers.map((o) => o.dealId), [a2.dealId, same.dealId]);
  assert.equal(res.excluded[a1.dealId], 'brand_dedupe');
});

test('host_unknown / host_disabled / no_eligible reasons', () => {
  assert.equal(selectOffers({ ...ctx([]), host: null }).reason, 'host_unknown');
  assert.equal(selectOffers(ctx([], { host: { uninstalledAt: NOW } })).reason, 'host_unknown');
  assert.equal(selectOffers(ctx([cand(1, ['gifts'])], { settings: { offersEnabled: false } })).reason, 'host_disabled');
  assert.equal(selectOffers(ctx([cand(1, ['beauty_skincare'])])).reason, 'no_eligible');
});

test('limit and max_offers', () => {
  const cs = [1, 2, 3, 4].map((b) => cand(b, ['gifts']));
  assert.equal(selectOffers(ctx(cs, { settings: { maxOffers: 3 } })).offers.length, 3);
  assert.equal(selectOffers(ctx(cs), U1_SCORE, 2).offers.length, 2);
});

test('isDealClaimable re-checks a single deal', () => {
  const ok = cand(1, ['gifts']);
  const bad = cand(2, ['beauty_skincare']);
  const x = ctx([ok, bad]);
  assert.deepEqual(isDealClaimable(x, ok.dealId), { ok: true, reason: null });
  assert.deepEqual(isDealClaimable(x, bad.dealId), { ok: false, reason: 'same_category' });
  assert.deepEqual(isDealClaimable(x, 999), { ok: false, reason: 'not_candidate' });
});

test('host with no categories sees no offers (host_no_category) and cannot claim', () => {
  const c = cand(1, ['gifts']);
  const x = ctx([c], { host: { categories: [] } });
  const r = selectOffers(x);
  assert.equal(r.reason, 'host_no_category');
  assert.deepEqual(r.offers, []);
  assert.deepEqual(isDealClaimable(x, c.dealId), { ok: false, reason: 'host_no_category' });
});

test('hostBrandList (merchant dashboard) agrees with selectOffers brand by brand', () => {
  const cs = [
    cand(1, ['fashion_apparel']), cand(2, ['beauty_skincare']), cand(3, ['beauty_makeup', 'gifts']), cand(4, []),
    cand(5, ['pets'], { allocatedCount: 100 }), cand(6, ['pets'], { currency: 'USD' }), cand(7, ['pets'], { brand: { isDemo: true } }),
    cand(8, ['pets'], { brand: { shopId: 1 } }),
  ];
  const variants = [
    {}, { settings: { allowSameCategory: true } }, { rules: { 3: 'block' } }, { blocked: ['gifts'] },
    { settings: { approvalMode: 'manual' }, rules: { 3: 'allow' } }, { host: { isDevStore: true } }, { host: { categories: [] } },
  ];
  for (const v of variants) {
    const c = ctx(cs, { ...v, currency: 'INR' });
    const list = hostBrandList(c);
    const visible = list.filter((b) => b.visible).map((b) => Number(b.brandId)).sort();
    const offered = selectOffers({ ...c, settings: { ...(v.settings ?? {}), maxOffers: 12 } }).offers.map((o) => o.brand.id).sort();
    assert.deepEqual(visible, offered, JSON.stringify(v));
    assert.ok(!list.some((b) => b.brandId === '8'), 'own brand never listed');
  }
  const r = Object.fromEntries(hostBrandList(ctx(cs, { currency: 'INR', rules: { 1: 'block' } })).map((b) => [b.brandId, b.reason ?? null]));
  assert.deepEqual(r, { 1: 'blocked', 2: 'same_category', 3: null, 4: 'no_category', 5: 'no_live_offer', 6: 'currency_mismatch' });
  assert.equal(hostBrandList(ctx(cs, { settings: { approvalMode: 'manual' } })).find((b) => b.brandId === '1').reason, 'needs_ok');
  assert.equal(hostBrandList(ctx(cs, { blocked: ['gifts'] })).find((b) => b.brandId === '3').reason, 'category_blocked');
  assert.ok(hostBrandList(ctx(cs, { host: { categories: [] } })).every((b) => !b.visible && b.reason === 'host_no_category'));
});

// Review M1: a category list holding a NULL (or any non-string) is "no category", never a pass.
test('hasValidCategories: only non-empty arrays of non-empty strings', () => {
  assert.equal(hasValidCategories(['gifts']), true);
  for (const bad of [null, undefined, [], [null], ['gifts', null], [''], [1], 'gifts', {}]) {
    assert.equal(hasValidCategories(bad), false, JSON.stringify(bad));
  }
});

test('M1: a brand with categories [null] is never served, also not to a same-category host', () => {
  const c = ctx([cand(9, [null])]);
  const sel = selectOffers(c);
  assert.deepEqual(sel.offers, []);
  assert.equal(Object.values(sel.excluded)[0], 'uncategorised');
  const row = hostBrandList({ ...c, order: { ...c.order, currency: null } })[0];
  assert.equal(row.visible, false);
  assert.equal(row.reason, 'no_category');
});

test('M1: a host with categories [null] gets host_no_category (no offers, nothing claimable)', () => {
  const c = ctx([cand(9, ['fashion_apparel'])], { host: { categories: [null] } });
  assert.equal(selectOffers(c).reason, 'host_no_category');
  assert.equal(isDealClaimable(c, c.candidates[0].dealId).reason, 'host_no_category');
  assert.equal(hostBrandList(c)[0].reason, 'host_no_category');
});

test('M5: publicClaimed and selectOffers never pass a code through', () => {
  const claimed = { dealId: 3, code: 'SECRET', title: 't', brand: { name: 'n', website: 'https://w' }, validTill: NOW };
  assert.deepEqual(publicClaimed(claimed), { dealId: 3, title: 't', brand: { name: 'n', website: 'https://w' }, validTill: NOW });
  assert.equal(publicClaimed(null), null);
  const sel = selectOffers(ctx([cand(9, ['fashion_apparel'])], { claimed }));
  assert.doesNotMatch(JSON.stringify(sel), /SECRET/);
});
