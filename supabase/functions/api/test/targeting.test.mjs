// WP17 targeting layer 1, pure unit tests (no database): SCOPE_U2 4.5 cases 17 to 33 plus price-band
// boundaries, config fallbacks, hide/boost interaction properties and the U1-order regression.
// DB-level cases (real migration 019 data, /offers vs /host/brands): affinity.db.test.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_TARGETING, evaluateDeal, effectiveSettings, hash32, hostBrandList, isDealClaimable, priceBandFit, redeemTerm,
  scoreDeal, selectOffers, targetingFrom,
} from '../lib/selection.ts';

const NOW = '2026-12-01T00:00:00.000Z';
const day = (n) => new Date(Date.parse(NOW) + n * 86400000).toISOString();
const PIDS = Array.from({ length: 200 }, (_, i) => `pid-${i}`);
const FLAGS_ON = { targeting_affinity: true, targeting_price_band: true, ranking_performance_terms: true, advertiser_learning: true };

let seq = 0;
function cand(brandId, cats, o = {}) {
  seq++;
  const { brand = {}, stats = {}, dealId, ...rest } = o;
  return {
    dealId: dealId ?? seq, brandId, title: `t${seq}`, description: '', image: '', category: null,
    isActive: true, status: 'live', startTime: day(-1), endTime: day(60), validTill: day(60),
    allocatedCount: 0, maxAllocations: 100, minOrderAmount: 0, codeMode: 'shared', availableCodes: 0, currency: 'INR',
    redeemMinSubtotal: 0, discountType: 'percentage', discountValue: 15, validityDays: 21, liftTest: false, liftControlBp: 500,
    brand: { id: brandId, name: `b${brandId}`, tagline: null, logo: '', website: 'https://b.example', isActive: true,
      reviewStatus: 'approved', categories: cats, isDemo: false, shopId: null, storeIdentifier: null,
      advertiserInstalled: true, budgetOk: true, learningConsent: false, ...brand },
    stats: { serves30d: 0, claims30d: 0, claims90d: 0, redemptions90d: 0, serves24h: 0, ...stats },
    ...rest,
  };
}
// Section 4.5 fixtures: host H {fashion_apparel}, affinity (fashion_apparel -> footwear 3), INR order 800 verified.
function ctx(candidates, o = {}) {
  return {
    now: NOW,
    order: { pid: o.pid ?? 'pid-1', shop: 'h.myshopify.com', orderId: '1', amount: o.amount ?? null, currency: o.currency ?? 'INR' },
    host: { id: 1, domain: 'h.myshopify.com', uninstalledAt: null, categories: ['fashion_apparel'], isDevStore: false,
      canVerifyOrders: true, ...(o.host ?? {}) },
    settings: o.settings ?? null, blockedCategories: o.blocked ?? [], rules: o.rules ?? {},
    hostOrder: o.hostOrder === undefined ? { totalPrice: 800, currency: 'INR', verified: true } : o.hostOrder,
    claimed: null, candidates,
    affinity: o.affinity ?? { footwear: 3, bags_luggage: 3, jewelry_watches: 2 },
    flags: { ...FLAGS_ON, ...(o.flags ?? {}) },
    config: o.config ?? {},
  };
}
const F = (o) => cand(1, ['footwear'], o);
const K = (o) => cand(2, ['kitchen_dining'], o);
const S = (o) => cand(3, ['fashion_apparel'], o);
const ids = (sel) => sel.offers.map((x) => x.dealId);
const reason = (d, c) => evaluateDeal(d, c, effectiveSettings(c.settings)).reason;
const rankOf = (sel, id) => sel.ranking.find((r) => r.dealId === id);

test('17. affinity: F (w=3) ranks above K for every one of 200 pids (rotation cannot overturn a full step)', () => {
  const f = F(), k = K();
  for (const pid of PIDS) assert.deepEqual(ids(selectOffers(ctx([k, f], { pid }))), [f.dealId, k.dealId], pid);
  const sel = selectOffers(ctx([f, k]));
  assert.equal(rankOf(sel, f.dealId).factors.affinity, 1.45);
  assert.equal(rankOf(sel, f.dealId).factors.affinityWeight, 3);
  assert.equal(rankOf(sel, k.dealId).factors.affinity, 1);
  assert.ok(1.45 * 0.85 > 1.0 * 1.15);
});

test('affinity weight is the max over host x brand categories; capped at affinity_max_weight', () => {
  const multi = cand(4, ['kitchen_dining', 'jewelry_watches', 'footwear']);
  const sel = selectOffers(ctx([multi]));
  assert.equal(rankOf(sel, multi.dealId).factors.affinityWeight, 3);
  const capped = selectOffers(ctx([multi], { affinity: { footwear: 99 } }));
  assert.equal(rankOf(capped, multi.dealId).factors.affinityWeight, 3);
  const none = selectOffers(ctx([multi], { affinity: {} }));
  assert.equal(rankOf(none, multi.dealId).factors.affinity, 1);
});

test('18. affinity never un-hides: blocked category and blocked brand stay hidden despite w=3', () => {
  const f = F(), k = K();
  let sel = selectOffers(ctx([f, k], { blocked: ['footwear'] }));
  assert.deepEqual(ids(sel), [k.dealId]);
  assert.equal(sel.excluded[f.dealId], 'blocked_category');
  sel = selectOffers(ctx([f, k], { rules: { 1: 'block' } }));
  assert.deepEqual(ids(sel), [k.dealId]);
  assert.equal(sel.excluded[f.dealId], 'blocked_brand');
});

test('19. competitor rule wins: same category hidden without opt-in; with opt-in last even with the best score and boosts', () => {
  // S is same category AND carries a footwear category (w=3 boost) AND has by far the best stats.
  const s = cand(3, ['fashion_apparel', 'footwear'], { stats: { serves30d: 1000, claims30d: 900 } });
  const f = F({ stats: { serves30d: 1000, claims30d: 1 } }), k = K({ stats: { serves30d: 1000, claims30d: 1 } });
  let sel = selectOffers(ctx([s, f, k]));
  assert.equal(sel.excluded[s.dealId], 'same_category');
  assert.ok(!ids(sel).includes(s.dealId));
  for (const pid of PIDS.slice(0, 50)) {
    sel = selectOffers(ctx([s, f, k], { pid, settings: { allowSameCategory: true } }));
    assert.equal(ids(sel).at(-1), s.dealId, pid);
    assert.equal(rankOf(sel, s.dealId).tier, 1);
    assert.ok(rankOf(sel, s.dealId).score > rankOf(sel, f.dealId).score, 'highest score, still last');
  }
});

test('20. manual approval: affinity does not bypass not_approved', () => {
  const f = F(), k = K();
  const sel = selectOffers(ctx([f, k], { settings: { approvalMode: 'manual' }, rules: { 2: 'allow' } }));
  assert.deepEqual(ids(sel), [k.dealId]);
  assert.equal(sel.excluded[f.dealId], 'not_approved');
});

test('21. price band hide: F min 5,000 on an 800 order (r = 6.25) is hidden, reason price_band; claim refused too', () => {
  const f = F({ redeemMinSubtotal: 5000 }), k = K();
  const c = ctx([f, k]);
  const sel = selectOffers(c);
  assert.deepEqual(ids(sel), [k.dealId]);
  assert.equal(sel.excluded[f.dealId], 'price_band');
  assert.deepEqual(isDealClaimable(c, f.dealId), { ok: false, reason: 'price_band' });
});

test('22. price band down-rank: F min 3,000 (factor 0.5 x 1.45 = 0.725) loses to K min 0 for every pid', () => {
  const f = F({ redeemMinSubtotal: 3000 }), k = K();
  for (const pid of PIDS) assert.deepEqual(ids(selectOffers(ctx([f, k], { pid }))), [k.dealId, f.dealId], pid);
  const sel = selectOffers(ctx([f, k]));
  assert.equal(rankOf(sel, f.dealId).factors.price, 0.5);
  assert.ok(1.0 / 0.725 > 1.15 / 0.85);
});

test('price band thresholds at the boundaries (r = 1.5, 3, 6 inclusive) and above', () => {
  const t = targetingFrom(ctx([]));
  const fit = (min) => priceBandFit({ redeemMinSubtotal: min, currency: 'INR' }, ctx([]), t);
  assert.deepEqual(fit(0), { r: null, factor: 1, hide: false });
  assert.equal(fit(800).factor, 1);
  assert.equal(fit(1200).factor, 1); // r = 1.5
  assert.equal(fit(1201).factor, 0.75);
  assert.equal(fit(2400).factor, 0.75); // r = 3
  assert.equal(fit(2401).factor, 0.5);
  assert.equal(fit(4800).factor, 0.5); // r = 6
  assert.equal(fit(4801).hide, true);
});

test('price band uses the verified host order before the URL amount', () => {
  const f = F({ redeemMinSubtotal: 5000 });
  // URL says 5,000, verified order says 800: verified wins -> hidden
  assert.equal(reason(f, ctx([f], { amount: 5000 })), 'price_band');
  // no verified order: URL amount 5,000 -> r = 1, shown
  assert.equal(reason(f, ctx([f], { amount: 5000, hostOrder: null })), null);
});

test('23. price band, unknown amount (no host order, no URL amount): no effect', () => {
  const f = F({ redeemMinSubtotal: 5000 });
  const c = ctx([f], { hostOrder: null, amount: null });
  assert.equal(reason(f, c), null);
  assert.equal(rankOf(selectOffers(c), f.dealId).factors.price, 1);
  // unknown advertiser currency: no effect either (cannot compare units)
  const g = F({ redeemMinSubtotal: 5000, currency: null });
  assert.equal(reason(g, ctx([g])), null);
});

test('24. reason order: a USD deal on an INR order is currency_mismatch, not price_band', () => {
  const f = F({ redeemMinSubtotal: 5000, currency: 'USD' });
  assert.equal(reason(f, ctx([f])), 'currency_mismatch');
});

test('25. validity: unique cohort expiring in 13 days hidden, 15 days shown; shared deal valid 10 days hidden', () => {
  const u13 = F({ codeMode: 'unique', availableCodes: 5, validTill: day(13) });
  const u15 = F({ codeMode: 'unique', availableCodes: 5, validTill: day(15) });
  const s10 = K({ validTill: day(10) });
  assert.equal(reason(u13, ctx([u13])), 'valid_till_soon');
  assert.equal(reason(u15, ctx([u15])), null);
  assert.equal(reason(s10, ctx([s10])), 'valid_till_soon');
  // founder can change the rule (t_targeting_config.validity)
  assert.equal(reason(s10, ctx([s10], { config: { validity: { min_days_left_to_serve: 7 } } })), null);
});

test('26. unique deal with no live cohort (validTill null) is no_codes, never NaN-eligible', () => {
  const u = F({ codeMode: 'unique', availableCodes: 5, validTill: null });
  assert.equal(reason(u, ctx([u])), 'no_codes');
  // a shared deal with a broken validTill is hidden too (valid_till_soon), not shown forever
  const s = K({ validTill: null });
  assert.equal(reason(s, ctx([s])), 'valid_till_soon');
});

test('27. host without read_orders: unique deals hidden host_unverifiable, shared deals still shown', () => {
  const u = F({ codeMode: 'unique', availableCodes: 5, validTill: day(20) });
  const s = K();
  const sel = selectOffers(ctx([u, s], { host: { canVerifyOrders: false } }));
  assert.deepEqual(ids(sel), [s.dealId]);
  assert.equal(sel.excluded[u.dealId], 'host_unverifiable');
  // missing flag (U1-shaped context) counts as "cannot verify"
  const c = ctx([u]);
  delete c.host.canVerifyOrders;
  assert.equal(reason(u, c), 'host_unverifiable');
});

test('28. consent: B (no consent) ignores its redemptions90d; A (consent) uses its own (WP20)', () => {
  const t = targetingFrom(ctx([]));
  const a0 = F({ brand: { learningConsent: true }, stats: { claims90d: 100, redemptions90d: 0 } });
  const a50 = { ...a0, stats: { ...a0.stats, redemptions90d: 50 } };
  const b0 = K({ brand: { learningConsent: false }, stats: { claims90d: 100, redemptions90d: 0 } });
  const b50 = { ...b0, stats: { ...b0.stats, redemptions90d: 50 } };
  assert.equal(scoreDeal(b0, ctx([b0]), 'p', t).score, scoreDeal(b50, ctx([b50]), 'p', t).score);
  assert.equal(redeemTerm(b50, t), 0.25);
  assert.notEqual(scoreDeal(a0, ctx([a0]), 'p', t).score, scoreDeal(a50, ctx([a50]), 'p', t).score);
  assert.equal(redeemTerm(a0, t), 1 / 104);
  assert.equal(redeemTerm(a50, t), 51 / 104);
  // the neutral value is founder-editable and is what non-consenting brands get
  assert.equal(redeemTerm(b0, targetingFrom({ config: { ranking: { redeem_neutral: 0.4 } } })), 0.4);
});

test('29. revoked consent (learningConsent false again): A scores exactly like the neutral term', () => {
  const t = targetingFrom(ctx([]));
  const on = F({ brand: { learningConsent: true }, stats: { claims90d: 40, redemptions90d: 30 } });
  const revoked = { ...on, brand: { ...on.brand, learningConsent: false } };
  const fresh = { ...on, brand: { ...on.brand, learningConsent: false }, stats: { ...on.stats, claims90d: 0, redemptions90d: 0 } };
  assert.notEqual(scoreDeal(on, ctx([on]), 'p', t).score, scoreDeal(revoked, ctx([revoked]), 'p', t).score);
  assert.equal(scoreDeal(revoked, ctx([revoked]), 'p', t).score, scoreDeal(fresh, ctx([fresh]), 'p', t).score);
  assert.equal(scoreDeal(revoked, ctx([revoked]), 'p', t).factors.redeemTerm, 0.25);
  // flag advertiser_learning off: everyone neutral, consent or not
  const off = targetingFrom(ctx([], { flags: { advertiser_learning: false } }));
  assert.equal(redeemTerm(on, off), 0.25);
  // missing or non-boolean consent is "no consent" (fail closed)
  for (const v of [undefined, null, 'true', 1]) assert.equal(redeemTerm({ ...on, brand: { ...on.brand, learningConsent: v } }, t), 0.25);
});

test('WP20: the redemption term is a smoothed rate in (0, 1]; prior mean equals the neutral value', () => {
  const t = targetingFrom(ctx([]));
  const term = (claims90d, redemptions90d) => redeemTerm(F({ brand: { learningConsent: true }, stats: { claims90d, redemptions90d } }), t);
  assert.equal(term(0, 0), 0.25); // no results yet: same as a non-consenting brand, no penalty
  assert.equal(term(10, 10), 11 / 14);
  assert.equal(term(10, 99), 11 / 14); // redemptions above claims are clamped (bad data never exceeds 1)
  assert.equal(term(-5, -1), 0.25); // negative or junk counts read as 0
  assert.equal(term('20', '5'), 6 / 24);
  for (const [c, r] of [[0, 0], [1, 1], [1000, 0], [1000, 1000], [3, 2]]) {
    const v = term(c, r);
    assert.ok(v > 0 && v <= 1, `${c}/${r} -> ${v}`);
  }
});

test('WP20: no code path reads another brand\'s redemption counts to score a brand (spy context)', () => {
  const reads = new Map(); // dealId -> Set(keys read)
  const spy = (d) => {
    reads.set(d.dealId, new Set());
    const stats = new Proxy(d.stats, { get(o, k) { if (typeof k === 'string') reads.get(d.dealId).add(k); return o[k]; } });
    return { ...d, stats };
  };
  const a = spy(F({ brand: { learningConsent: true }, stats: { claims90d: 50, redemptions90d: 20 } }));
  const b = spy(K({ brand: { learningConsent: false }, stats: { claims90d: 80, redemptions90d: 70 } }));
  const c = spy(cand(9, ['bags_luggage'], { brand: { learningConsent: true }, stats: { claims90d: 5, redemptions90d: 1 } }));
  const t = targetingFrom(ctx([]));
  // redeemTerm(x) touches only x's own stats object
  for (const x of [a, b, c]) {
    for (const s of reads.values()) s.clear();
    redeemTerm(x, t);
    for (const [id, s] of reads) if (id !== x.dealId) assert.equal(s.size, 0, `redeemTerm(${x.dealId}) read deal ${id}`);
  }
  // a full selection never reads the redemption counts of a non-consenting brand
  for (const s of reads.values()) s.clear();
  selectOffers(ctx([a, b, c]));
  assert.ok(!reads.get(b.dealId).has('redemptions90d') && !reads.get(b.dealId).has('claims90d'), [...reads.get(b.dealId)].join());
  assert.ok(reads.get(a.dealId).has('redemptions90d'));
  // and a brand's score is a function of its own data only: changing B (or C) leaves A's score unchanged
  const scoreA = (others) => rankOf(selectOffers(ctx([a, ...others])), a.dealId).score;
  const base = scoreA([b, c]);
  const b2 = { ...b, stats: { ...b.stats, redemptions90d: 0, claims90d: 9000 } };
  const c2 = { ...c, stats: { ...c.stats, redemptions90d: 900, claims90d: 900 } };
  assert.equal(scoreA([b2, c2]), base);
  assert.equal(scoreA([]), base);
});

test('WP20: learning never overrides a hide (competitor rule, blocks, manual approval, price band)', () => {
  const best = { learningConsent: true };
  const stats = { claims90d: 1000, redemptions90d: 1000, serves30d: 1000, claims30d: 900 };
  const s = S({ brand: best, stats });
  assert.equal(reason(s, ctx([s])), 'same_category');
  assert.deepEqual(ids(selectOffers(ctx([s]))), []);
  const f = F({ brand: best, stats });
  assert.equal(reason(f, ctx([f], { blocked: ['footwear'] })), 'blocked_category');
  assert.equal(reason(f, ctx([f], { rules: { 1: 'block' } })), 'blocked_brand');
  assert.equal(reason(f, ctx([f], { settings: { approvalMode: 'manual' } })), 'not_approved');
  const pb = F({ brand: best, stats, redeemMinSubtotal: 5000 });
  assert.equal(reason(pb, ctx([pb])), 'price_band');
  // with same-category opt-in, the consenting top performer still ranks after every tier-0 offer
  const k = K();
  const sel = selectOffers(ctx([s, k], { settings: { allowSameCategory: true } }));
  assert.deepEqual(ids(sel), [k.dealId, s.dealId]);
});

test('30. ranking_performance_terms off: claim and serve counts are ignored (tie before rotation)', () => {
  const hi = K({ stats: { serves30d: 5000, claims30d: 2500 } });
  const lo = cand(5, ['kitchen_dining'], { stats: { serves30d: 5000, claims30d: 1 } });
  const sel = selectOffers(ctx([hi, lo], { flags: { ranking_performance_terms: false } }));
  const a = rankOf(sel, hi.dealId), b = rankOf(sel, lo.dealId);
  assert.ok(Math.abs(a.score / a.factors.rotation - b.score / b.factors.rotation) < 1e-12); // tie up to float rounding
  const on = selectOffers(ctx([hi, lo]));
  assert.ok(rankOf(on, hi.dealId).score / rankOf(on, hi.dealId).factors.rotation >
            rankOf(on, lo.dealId).score / rankOf(on, lo.dealId).factors.rotation);
});

test('31. targeting_affinity off: F and K tie before rotation; targeting_price_band off: case 21 deal is shown', () => {
  const f = F(), k = K();
  const sel = selectOffers(ctx([f, k], { flags: { targeting_affinity: false } }));
  const a = rankOf(sel, f.dealId), b = rankOf(sel, k.dealId);
  assert.ok(Math.abs(a.score / a.factors.rotation - b.score / b.factors.rotation) < 1e-12); // tie up to float rounding
  const seen = new Set(PIDS.map((pid) => ids(selectOffers(ctx([f, k], { pid, flags: { targeting_affinity: false } })))[0]));
  assert.deepEqual(seen, new Set([f.dealId, k.dealId]), 'rotation flips them across orders again');
  const g = F({ redeemMinSubtotal: 5000 });
  assert.deepEqual(ids(selectOffers(ctx([g], { flags: { targeting_price_band: false } }))), [g.dealId]);
});

test('32. /host/brands agrees with /offers (amount unknown) across the new fixtures and every host control', () => {
  const cs = [
    F(), K(), S(), cand(6, ['bags_luggage'], { redeemMinSubtotal: 50000 }), // price band: never applies to the dashboard
    cand(7, ['eyewear'], { codeMode: 'unique', availableCodes: 3, validTill: day(20) }),
    cand(8, ['pets'], { codeMode: 'unique', availableCodes: 0, validTill: day(20) }),
    cand(9, ['toys_games'], { validTill: day(10) }), cand(10, ['gifts'], { codeMode: 'unique', availableCodes: 3, validTill: null }),
    cand(11, ['electronics'], { currency: 'USD' }), cand(12, []),
  ];
  const variants = [
    {}, { settings: { allowSameCategory: true } }, { rules: { 1: 'block' } }, { blocked: ['footwear'] },
    { settings: { approvalMode: 'manual' }, rules: { 7: 'allow', 2: 'allow' } }, { host: { canVerifyOrders: false } },
    { host: { categories: [] } }, { flags: { targeting_affinity: false, targeting_price_band: false } },
    { config: { validity: { min_days_left_to_serve: 7 } } },
  ];
  for (const v of variants) {
    // the dashboard context: shop currency, amount unknown (fn_host_brand_context); a verified order would be
    // ignored by hostBrandList on purpose, so pass one to prove it
    const c = ctx(cs, { ...v, hostOrder: { totalPrice: 800, currency: 'INR' } });
    const visible = hostBrandList(c).filter((b) => b.visible).map((b) => Number(b.brandId)).sort((a, b) => a - b);
    const offered = selectOffers({ ...c, hostOrder: null, settings: { ...(v.settings ?? {}), maxOffers: 12 } })
      .offers.map((o) => o.brand.id).sort((a, b) => a - b);
    assert.deepEqual(visible, offered, JSON.stringify(v));
  }
  const r = Object.fromEntries(hostBrandList(ctx(cs)).map((b) => [b.brandId, b.reason ?? null]));
  assert.equal(r[6], null, 'price band never hides a brand in the dashboard');
  assert.equal(r[3], 'same_category');
  assert.equal(r[9], 'no_live_offer');
  assert.equal(hostBrandList(ctx(cs, { host: { canVerifyOrders: false } })).find((b) => b.brandId === '7').reason, 'no_live_offer');
});

test('33. determinism: same pid twice gives the identical order, ranking and factors', () => {
  const cs = [F(), K(), cand(13, ['jewelry_watches']), cand(14, ['bags_luggage'], { redeemMinSubtotal: 2000 })];
  for (const pid of PIDS.slice(0, 20)) {
    assert.deepEqual(selectOffers(ctx(cs, { pid })), selectOffers(ctx(cs, { pid })));
  }
});

test('host with no categories sees nothing, whatever the affinity data says', () => {
  for (const cats of [[], [null], null]) {
    const sel = selectOffers(ctx([F(), K()], { host: { categories: cats }, affinity: { footwear: 3, kitchen_dining: 3 } }));
    assert.equal(sel.reason, 'host_no_category');
    assert.deepEqual(sel.offers, []);
  }
});

test('property: boosts never change WHICH deals are shown, only their order (random fixtures)', () => {
  const cats = ['footwear', 'kitchen_dining', 'fashion_apparel', 'bags_luggage', 'pets', 'gifts', 'eyewear'];
  for (let i = 0; i < 300; i++) {
    const rnd = (n) => hash32(`prop:${i}:${n}`) / 2 ** 32;
    const cs = Array.from({ length: 6 }, (_, j) => cand(100 + j, [cats[Math.floor(rnd(`c${j}`) * cats.length)]], {
      stats: { serves30d: Math.floor(rnd(`s${j}`) * 2000), claims30d: Math.floor(rnd(`k${j}`) * 100) },
      allocatedCount: rnd(`a${j}`) < 0.1 ? 100 : 0,
    }));
    const o = { pid: `p${i}`, settings: { allowSameCategory: rnd('same') < 0.5, maxOffers: 12 },
      blocked: rnd('blk') < 0.3 ? ['pets'] : [], rules: rnd('rule') < 0.3 ? { 101: 'block' } : {} };
    const on = selectOffers(ctx(cs, o));
    const off = selectOffers(ctx(cs, { ...o, flags: { targeting_affinity: false, targeting_price_band: false } }));
    assert.deepEqual(new Set(ids(on)), new Set(ids(off)), `fixture ${i}`);
    assert.deepEqual(on.excluded, off.excluded);
    // tier order holds: no tier-1 offer before a tier-0 offer
    const tiers = on.ranking.map((r) => r.tier);
    assert.deepEqual(tiers, [...tiers].sort((a, b) => a - b));
  }
});

test('fairness: the exploration floor still lifts a new offer above a mature 2% offer at equal affinity', () => {
  const fresh = F();
  const mature = cand(15, ['footwear'], { stats: { serves30d: 1000, claims30d: 20 } });
  for (const pid of PIDS.slice(0, 50)) assert.equal(ids(selectOffers(ctx([mature, fresh], { pid })))[0], fresh.dealId);
});

// Independent copy of the U1 score (SCOPE 7.1, redeemRate = 1): U2 with targeting flags off must give the
// same order on U1-style fixtures (no affinity data, no minimum spend).
function u1Order(cs, pid) {
  const u1 = (d) => {
    const s = d.stats;
    let base = ((s.claims30d + 1) / (s.serves30d + 20)) * 1.5;
    if (s.serves30d < 200) base = Math.max(base, 0.05 * 1.5);
    return base * (0.85 + 0.3 * (hash32(`${pid}:${d.dealId}`) / 2 ** 32));
  };
  return [...cs].sort((a, b) => u1(b) - u1(a) || a.stats.serves24h - b.stats.serves24h || a.dealId - b.dealId).map((d) => d.dealId);
}
test('flags off restore the U1 ranking order (U1 fixtures, 200 pids)', () => {
  const cs = [1, 2, 3, 4, 5, 6].map((b) => cand(200 + b, ['kitchen_dining'], {
    stats: { serves30d: [0, 150, 500, 1000, 3000, 250][b - 1], claims30d: [0, 3, 25, 20, 300, 5][b - 1] },
  }));
  for (const pid of PIDS) {
    const sel = selectOffers(ctx(cs, { pid, settings: { maxOffers: 12 }, flags: { targeting_affinity: false, targeting_price_band: false } }));
    assert.deepEqual(ids(sel), u1Order(cs, pid), pid);
  }
});

test('config: founder edits apply; invalid values fall back to the defaults', () => {
  const t = targetingFrom({ config: { ranking: { affinity_step: 0.3 }, price_band: { low_upto: 4 } } });
  assert.equal(t.ranking.affinityStep, 0.3);
  assert.equal(t.priceBand.lowUpto, 4);
  const bad = targetingFrom({ config: { ranking: { affinity_step: 'x', redeem_neutral: -1 }, price_band: { full_upto: 9, mid_upto: 3 },
    validity: { min_days_left_to_serve: 0 } }, flags: { targeting_affinity: 'yes' } });
  assert.equal(bad.ranking.affinityStep, DEFAULT_TARGETING.ranking.affinityStep);
  assert.equal(bad.ranking.redeemNeutral, 0.25);
  assert.deepEqual(bad.priceBand, DEFAULT_TARGETING.priceBand, 'unordered bands fall back as a whole');
  assert.equal(bad.validity.minDaysLeftToServe, 14);
  assert.equal(bad.flags.affinity, true, 'non-boolean flag = default');
  assert.deepEqual(targetingFrom(null), DEFAULT_TARGETING);
  const f = F(), k = K();
  const sel = selectOffers(ctx([f, k], { config: { ranking: { affinity_step: 0.3 } } }));
  assert.equal(rankOf(sel, f.dealId).factors.affinity, 1.9);
});

test('offer response shape: expiresAt, validityDays, discount, mode; no internal fields leak', () => {
  const u = F({ codeMode: 'unique', availableCodes: 3, validTill: day(25), redeemMinSubtotal: 999, discountType: 'fixed_amount',
    discountValue: 300, validityDays: 21, currency: 'inr' });
  const s = K({ validTill: day(40), discountType: null, discountValue: null });
  const sel = selectOffers(ctx([u, s], { hostOrder: null }));
  const byId = Object.fromEntries(sel.offers.map((o) => [o.dealId, o]));
  assert.deepEqual(Object.keys(byId[u.dealId]).sort(),
    ['brand', 'category', 'dealId', 'description', 'discount', 'expiresAt', 'image', 'mode', 'title', 'validTill', 'validityDays']);
  assert.deepEqual(byId[u.dealId].discount, { type: 'fixed_amount', value: 300, minSubtotal: 999, currency: 'INR' });
  assert.equal(byId[u.dealId].expiresAt, day(25));
  assert.equal(byId[u.dealId].validTill, day(25));
  assert.equal(byId[u.dealId].validityDays, 21);
  assert.equal(byId[u.dealId].mode, 'coupon');
  assert.equal(byId[s.dealId].validityDays, null, 'legacy shared code: fixed expiry, no validity window');
  assert.deepEqual(byId[s.dealId].discount, { type: null, value: null, minSubtotal: 0, currency: 'INR' });
  assert.doesNotMatch(JSON.stringify(sel.offers), /stats|learningConsent|redeemMinSubtotal|liftControlBp|availableCodes/);
});

test('price-band hides are logged as a count for 1 in 10 orders, without pid or deal ids', async () => {
  const { logPriceBandHides } = await import('../lib/handlers.ts');
  const lines = [];
  for (let i = 0; i < 1000; i++) logPriceBandHides({ excluded: { 7: 'price_band', 8: 'price_band', 9: 'sold_out' } }, `pid-${i}`, (s) => lines.push(s));
  assert.ok(lines.length > 60 && lines.length < 140, String(lines.length));
  assert.deepEqual(JSON.parse(lines[0]), { event: 'price_band_hides', n: 2 });
  const none = [];
  for (let i = 0; i < 100; i++) logPriceBandHides({ excluded: { 9: 'sold_out' } }, `pid-${i}`, (s) => none.push(s));
  assert.equal(none.length, 0);
});

test('guidance: label, generic text, rows without a source dropped, arithmetic and warnings (no data used)', async () => {
  const g = await import('../lib/guidance.ts');
  const res = g.guidanceResponse([
    { category: 'footwear', unit: 'percent', typicalMin: '10', typicalMax: '20', sourceName: 'Report', sourceUrl: 'https://a.example', asOf: '2026-01-01', note: '' },
    { category: null, unit: 'percent', typicalMin: 5, typicalMax: 15, sourceName: 'No link', sourceUrl: 'http://b.example', asOf: '2026-01-01', note: '' },
  ]);
  assert.equal(res.label, 'Guidance from public sources, not from Shoperks or store data');
  assert.equal(res.rows.length, 1);
  assert.equal(res.rows[0].typicalMin, 10);
  assert.match(g.guidanceResponse(null).genericText, /^Most first-order offers/);
  assert.equal(g.discountExample('percentage', 15), 'On a INR 1,000 order this is INR 150 off.');
  assert.equal(g.discountExample('fixed_amount', 300, 800), 'On a INR 800 order this is INR 300 off.');
  assert.deepEqual(g.discountWarnings('percentage', 15, 0), []);
  assert.equal(g.discountWarnings('percentage', 4, 0).length, 1);
  assert.equal(g.discountWarnings('percentage', 60, 500).length, 2);
  assert.match(g.discountWarnings('fixed_amount', 100, 500)[0], /spend less than your regulars/);
});
