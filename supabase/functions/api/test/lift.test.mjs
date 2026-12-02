// WP21 coupon lift test, pure unit tests (no database): arm assignment (SCOPE_U2 7.3) and the report statistics
// (7.4). DB-level cases (stored arms, link-arm serving and claim refusal, fn_advertiser_lift): lift.db.test.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  armFor, assignArm, hash32, isDealClaimable, liftBucket, liftControlBp, selectOffers, targetingFrom,
} from '../lib/selection.ts';
import {
  armCounts, DEFAULT_LIFT_CONFIG, liftConfigFrom, liftReport, newcombe, revenueDiff, revenueMoments, wilson, Z_DIFF,
} from '../lib/lift.ts';
import { applyServeArms } from '../lib/handlers.ts';

const NOW = '2026-12-01T00:00:00.000Z';
const day = (n) => new Date(Date.parse(NOW) + n * 86400000).toISOString();
const ON = targetingFrom({ flags: { lift_test: true } });
const OFF = targetingFrom({ flags: { lift_test: false } });

function cand(dealId, o = {}) {
  return {
    dealId, brandId: dealId, title: 't', description: '', image: '', category: null, isActive: true, status: 'live',
    startTime: day(-1), endTime: day(60), validTill: day(60), allocatedCount: 0, maxAllocations: 100, minOrderAmount: 0,
    codeMode: 'shared', availableCodes: 0, currency: 'INR', redeemMinSubtotal: 0, liftTest: true, liftControlBp: 500,
    brand: { id: dealId, name: `b${dealId}`, tagline: null, logo: '', website: `https://b${dealId}.example/shop?x=1`, isActive: true,
      reviewStatus: 'approved', categories: [`cat_${dealId}`], isDemo: false, shopId: null, storeIdentifier: null,
      advertiserInstalled: true, budgetOk: true },
    stats: { serves30d: 0, claims30d: 0, claims90d: 0, redemptions90d: 0, serves24h: 0 },
    ...o,
  };
}
function ctx(candidates, o = {}) {
  return {
    now: NOW, order: { pid: o.pid ?? 'p', shop: 'h.example', orderId: '1', amount: null, currency: 'INR' },
    host: { id: 1, domain: 'h.example', uninstalledAt: null, categories: ['fashion_apparel'], isDevStore: false, canVerifyOrders: true },
    settings: null, blockedCategories: [], rules: {}, hostOrder: null, claimed: null, candidates,
    flags: { lift_test: true, ...(o.flags ?? {}) }, serveArms: o.serveArms ?? {},
  };
}

// ------------------------------------------------------------------------------------------- arms

test('bucket = FNV-1a 32 of "lift:" + pid + ":" + dealId, mod 10000 (shared test vectors)', () => {
  assert.equal(hash32(''), 0x811c9dc5);
  assert.equal(hash32('a'), 0xe40c292c);
  assert.equal(hash32('foobar'), 0xbf9cf968);
  assert.equal(liftBucket('pid-1', 7), hash32('lift:pid-1:7') % 10000);
  assert.equal(liftBucket('pid-1', '7'), liftBucket('pid-1', 7));
  assert.notEqual(liftBucket('pid-1', 7), liftBucket('pid-1', 8));
});

test('arms are deterministic: same pid and deal, same arm, every time and in every selection', () => {
  const d = cand(42);
  // Another offer that is always a coupon (not in the test), so deal 42 is in the test (review U2 M2).
  const other = cand(43, { liftTest: false });
  for (let i = 0; i < 500; i++) {
    const pid = `pid-${i}`;
    const a = assignArm(pid, d, ON);
    assert.equal(assignArm(pid, d, ON), a);
    const s1 = selectOffers(ctx([d, other], { pid })), s2 = selectOffers(ctx([d, other], { pid }));
    assert.equal(s1.offers.find((o) => o.dealId === 42).mode, a);
    assert.deepEqual(s1.offers, s2.offers);
    assert.deepEqual(s1.liftExcluded, []);
  }
});

test('5% split: over 100,000 synthetic pids the link share is within 0.3 points of 5% (per deal and overall)', () => {
  let total = 0, link = 0;
  for (const dealId of [1, 77, 123456]) {
    const d = cand(dealId);
    let n = 0;
    for (let i = 0; i < 100_000; i++) if (assignArm(`shopify-order-${i}-${dealId * 31}`, d, ON) === 'link') n++;
    assert.ok(Math.abs(n / 100_000 - 0.05) <= 0.003, `deal ${dealId}: ${n / 1000}%`);
    total += 100_000;
    link += n;
  }
  assert.ok(Math.abs(link / total - 0.05) <= 0.003);
  // a different share is honoured too (20% = 2000 bp)
  const d20 = cand(5, { liftControlBp: 2000 });
  let n = 0;
  for (let i = 0; i < 100_000; i++) if (assignArm(`p${i}`, d20, ON) === 'link') n++;
  assert.ok(Math.abs(n / 100_000 - 0.2) <= 0.003, String(n));
});

test('arms are independent across offers of the same order (no order-level holdout)', () => {
  const a = cand(1), b = cand(2);
  let both = 0, onlyOne = 0;
  for (let i = 0; i < 40_000; i++) {
    const x = assignArm(`o${i}`, a, ON) === 'link', y = assignArm(`o${i}`, b, ON) === 'link';
    if (x && y) both++;
    else if (x || y) onlyOne++;
  }
  // independent at 5% each: both ~ 0.25%, exactly one ~ 9.5%
  assert.ok(both / 40_000 < 0.006, String(both));
  assert.ok(Math.abs(onlyOne / 40_000 - 0.095) < 0.01, String(onlyOne));
});

test('flag lift_test off, offer not in the test, or 0 bp: every new serve is "coupon"', () => {
  const d = cand(3);
  const linkPid = Array.from({ length: 1000 }, (_, i) => `q${i}`).find((p) => assignArm(p, d, ON) === 'link');
  assert.ok(linkPid);
  assert.equal(assignArm(linkPid, d, OFF), 'coupon');
  assert.equal(assignArm(linkPid, { ...d, liftTest: false }, ON), 'coupon');
  assert.equal(assignArm(linkPid, { ...d, liftTest: undefined }, ON), 'coupon');
  assert.equal(assignArm(linkPid, { ...d, liftControlBp: 0 }, ON), 'coupon');
  // the DB default flag is off: a context without the key never assigns "link"
  assert.equal(assignArm(linkPid, d, targetingFrom({})), 'coupon');
  for (let i = 0; i < 2000; i++) assert.equal(selectOffers(ctx([d], { pid: `z${i}`, flags: { lift_test: false } })).offers[0].mode, 'coupon');
});

test('control share is clamped to the DB range 0..2000 bp; junk is 0', () => {
  assert.equal(liftControlBp({ liftControlBp: 500 }), 500);
  assert.equal(liftControlBp({ liftControlBp: 9000 }), 2000);
  assert.equal(liftControlBp({ liftControlBp: -3 }), 0);
  assert.equal(liftControlBp({ liftControlBp: 'x' }), 0);
  assert.equal(liftControlBp({}), 0);
});

test('a stored arm always wins: reused after the share changes, after the flag goes off, never re-drawn', () => {
  const d = cand(4);
  const pids = Array.from({ length: 3000 }, (_, i) => `r${i}`);
  const linkPid = pids.find((p) => assignArm(p, d, ON) === 'link');
  const couponPid = pids.find((p) => assignArm(p, d, ON) === 'coupon');
  // stored link stays link with 0 bp, with the test switched off and with the flag off
  for (const o of [{ liftControlBp: 0 }, { liftTest: false }]) {
    const c = ctx([{ ...d, ...o }], { pid: linkPid, serveArms: { 4: 'link' } });
    assert.equal(armFor(c, c.candidates[0]), 'link');
  }
  // (next to another claimable offer: a lone stored link is released as a coupon, re-review R2)
  const offFlag = ctx([d, cand(9, { liftTest: false })], { pid: linkPid, serveArms: { 4: 'link' }, flags: { lift_test: false } });
  assert.equal(selectOffers(offFlag).offers.find((o) => o.dealId === 4).mode, 'link');
  // stored coupon stays coupon even at the maximum share
  const c = ctx([{ ...d, liftControlBp: 2000 }], { pid: couponPid, serveArms: { 4: 'coupon' } });
  assert.equal(armFor(c, c.candidates[0]), 'coupon');
  // unknown stored values are ignored (fall back to the deterministic arm)
  const junk = ctx([d], { pid: linkPid, serveArms: { 4: 'holdout' } });
  assert.equal(armFor(junk, d), 'link');
});

test('link arm: same eligibility and position rules, never claimable (also before /offers stored the arm)', () => {
  const d = cand(6), other = cand(7, { liftTest: false });
  const pid = Array.from({ length: 2000 }, (_, i) => `s${i}`).find((p) => assignArm(p, d, ON) === 'link');
  const sel = selectOffers(ctx([d, other], { pid }));
  assert.deepEqual(sel.offers.map((o) => [o.dealId, o.mode]).sort(), [[6, 'link'], [7, 'coupon']]);
  assert.equal(sel.offers.find((o) => o.dealId === 6).shopUrl, undefined, 'shopUrl comes with the token (handler)');
  assert.deepEqual(isDealClaimable(ctx([d, other], { pid }), 6), { ok: false, reason: 'lift_link' });
  assert.deepEqual(isDealClaimable(ctx([d, other], { pid }), 7), { ok: true, reason: null });
  // a hidden deal stays hidden whatever its arm (arm is decided after eligibility)
  const hidden = { ...d, status: 'paused' };
  assert.equal(selectOffers(ctx([hidden], { pid })).offers.length, 0);
  assert.equal(isDealClaimable(ctx([hidden], { pid }), 6).reason, 'not_live');
});

test('applyServeArms: the arm SQL stored is what the buyer sees; link gets website + sp token, coupon no shopUrl', () => {
  const offers = [
    { dealId: 1, mode: 'coupon', brand: { website: 'https://one.example/?ref=a' } },
    { dealId: 2, mode: 'link', brand: { website: 'https://two.example' } },
    { dealId: 3, mode: 'link', brand: { website: 'https://three.example' }, shopUrl: 'x' },
  ];
  applyServeArms(offers, [
    { deal_id: '1', ref_token: '0123456789abcdef', arm: 'link' }, // stored earlier as link: wins
    { deal_id: '2', ref_token: 'fedcba9876543210', arm: 'link' },
    { deal_id: '3', ref_token: 'aaaaaaaaaaaaaaaa', arm: 'coupon' }, // stored earlier as coupon: wins
  ]);
  assert.deepEqual(offers.map((o) => [o.mode, o.shopUrl]), [
    ['link', 'https://one.example/?ref=a&sp=0123456789abcdef'],
    ['link', 'https://two.example/?sp=fedcba9876543210'],
    ['coupon', undefined],
  ]);
  // no rows (older rpc fake): keep the selection's arm
  const o2 = [{ dealId: 9, mode: 'coupon', brand: { website: 'https://n.example' } }];
  applyServeArms(o2, null);
  assert.equal(o2[0].mode, 'coupon');
});

// ------------------------------------------------------------------------------------------- statistics

const close = (a, b, eps = 5e-5) => assert.ok(Math.abs(a - b) <= eps, `${a} vs ${b}`);

test('Wilson score interval matches published values (Newcombe 1998, Stat Med 17:857, Table I)', () => {
  const [l1, u1] = wilson(81, 263);
  close(l1, 0.2553); close(u1, 0.3662);
  const [l2, u2] = wilson(15, 148);
  close(l2, 0.0624); close(u2, 0.1605);
  const [l3, u3] = wilson(0, 20);
  close(l3, 0); close(u3, 0.1611);
  assert.deepEqual(wilson(0, 0), [0, 1]);
});

test('Newcombe hybrid score interval matches published values (Newcombe 1998, Table II, method 10)', () => {
  const ref = [
    [56, 70, 48, 80, 0.0524, 0.3339],
    [9, 10, 3, 10, 0.1705, 0.8090],
    [6, 7, 2, 7, 0.0582, 0.8062],
    [5, 56, 0, 29, -0.0381, 0.1926],
    [0, 10, 0, 20, -0.1611, 0.2775],
    [0, 10, 0, 10, -0.2775, 0.2775],
    [10, 10, 0, 20, 0.6791, 1.0],
    [10, 10, 0, 10, 0.6075, 1.0],
  ];
  for (const [x1, n1, x2, n2, lo, hi] of ref) {
    const r = newcombe(x1, n1, x2, n2);
    close(r.lo, lo); close(r.hi, hi);
    close(r.d, x1 / n1 - x2 / n2, 1e-12);
  }
});

test('revenue per serve: moments and Welch interval equal a direct computation over every serve', () => {
  // coupon: 8 serves, orders 500, 700, 1200 (5 serves with no order = 0); link: 6 serves, one order of 900
  const couponTotals = [500, 700, 1200, 0, 0, 0, 0, 0];
  const linkTotals = [900, 0, 0, 0, 0, 0];
  const agg = (xs, orders) => ({ serves: xs.length, orders, ordersAny: orders, claims: 0,
    revenue: xs.reduce((s, x) => s + x, 0), revenueSq: xs.reduce((s, x) => s + x * x, 0) });
  const direct = (xs) => {
    const m = xs.reduce((s, x) => s + x, 0) / xs.length;
    return { m, v: xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1) };
  };
  const c = agg(couponTotals, 3), l = agg(linkTotals, 1);
  const dc = direct(couponTotals), dl = direct(linkTotals);
  const mc = revenueMoments(c.revenue, c.revenueSq, c.serves);
  close(mc.mean, dc.m, 1e-9); close(mc.variance, dc.v, 1e-6);
  const r = revenueDiff(c, l);
  const se = Math.sqrt(dc.v / 8 + dl.v / 6);
  close(r.d, dc.m - dl.m, 1e-9);
  close(r.lo, dc.m - dl.m - 1.959963984540054 * se, 1e-6);
  close(r.hi, dc.m - dl.m + 1.959963984540054 * se, 1e-6);
  // hand values: mean 300 vs 150
  close(r.d, 150, 1e-9);
  assert.deepEqual(revenueMoments(0, 0, 0), { mean: 0, variance: 0 });
  assert.deepEqual(revenueMoments(100, 10000, 1), { mean: 100, variance: 0 });
});

const arm = (serves, orders, o = {}) => ({ serves, orders, ordersAny: orders, revenue: orders * 1000, revenueSq: orders * 1e6 * 1.2, claims: 0, ...o });

test('minimum-sample warnings fire exactly at the thresholds; no comparison is returned below them', () => {
  const ok = liftReport(arm(19000, 400), arm(1000, 5));
  assert.deepEqual(ok.warnings, []);
  assert.notEqual(ok.status, 'not_enough_data');
  const cases = [
    [arm(19000, 400), arm(999, 5), ['min_serves_per_arm']],
    [arm(19000, 24), arm(1000, 5), ['min_orders_total']],
    [arm(19000, 400), arm(1000, 4), ['min_orders_control']],
    [arm(0, 0), arm(0, 0), ['min_serves_per_arm', 'min_orders_total', 'min_orders_control']],
  ];
  for (const [c, l, w] of cases) {
    const r = liftReport(c, l);
    assert.equal(r.status, 'not_enough_data');
    assert.deepEqual(r.warnings, w);
    assert.equal(r.diff, null);
    assert.equal(r.revenueDiff, null);
    assert.equal(r.relativeLift, null);
    assert.equal(r.headline, 'Not enough data yet');
    assert.doesNotMatch(r.message, /added|extra|more orders|fewer/);
  }
  // thresholds come from t_targeting_config.lift
  const cfg = liftConfigFrom({ min_serves_per_arm: 10, min_orders_total: 2, min_orders_control: 1 });
  assert.notEqual(liftReport(arm(100, 3), arm(10, 1), cfg).status, 'not_enough_data');
  assert.deepEqual(liftConfigFrom({ min_serves_per_arm: -1, window_days: 'x' }), DEFAULT_LIFT_CONFIG);
});

test('"No clear difference yet" while the interval includes 0; never a lift sentence then', () => {
  const r = liftReport(arm(20000, 220), arm(1100, 11));
  assert.equal(r.status, 'no_clear_difference');
  assert.ok(r.diff.ci[0] < 0 && r.diff.ci[1] > 0);
  assert.equal(r.relativeLift, null);
  assert.equal(r.headline, 'No clear difference yet');
  assert.match(r.message, /includes no difference at all/);
});

test('a clear result: "about N orders per 1,000 views (range A to B)"; relative lift only with >= 10 link orders', () => {
  const r = liftReport(arm(38000, 1064), arm(2000, 22));
  assert.equal(r.status, 'result');
  assert.equal(r.diff.ordersPer1000, 17);
  const nd = newcombe(1064, 38000, 22, 2000, Z_DIFF);
  close(r.diff.ci[0], nd.lo * 1000, 0.006); close(r.diff.ci[1], nd.hi * 1000, 0.006);
  assert.equal(r.message, `Your coupon added about 17 orders per 1,000 views (range ${(Math.round(nd.lo * 10000) / 10).toFixed(1)} to ${(Math.round(nd.hi * 10000) / 10).toFixed(1)}).`);
  assert.equal(r.relativeLift, Math.round((0.028 / 0.011 - 1) * 1e4) / 1e4);
  // 9 link orders: clear result but no relative lift
  const r9 = liftReport(arm(30000, 900, {}), arm(1500, 9));
  assert.equal(r9.status, 'result');
  assert.equal(r9.relativeLift, null);
  // coupon worse than the link: said plainly, no "added"
  const neg = liftReport(arm(20000, 100), arm(1000, 30));
  assert.equal(neg.status, 'result');
  assert.ok(neg.diff.ordersPer1000 < 0);
  assert.match(neg.message, /^Buyers who got only your link ordered more often/);
  // the words never use an em dash
  for (const x of [r, r9, neg, liftReport(arm(1, 0), arm(0, 0))]) assert.doesNotMatch(JSON.stringify(x), /\u2014/);
});

test('fn_lift_counts rows are normalised (pg bigint and numeric arrive as strings; missing arm = zeros)', () => {
  const c = armCounts({ arm: 'coupon', serves: '1200', orders_token: '30', orders_any: '41', gmv_token: '30500.50', gmv_token_sq: '4.1e7', claims: '310' });
  assert.deepEqual(c, { serves: 1200, orders: 30, ordersAny: 41, revenue: 30500.5, revenueSq: 4.1e7, claims: 310 });
  assert.deepEqual(armCounts(undefined), { serves: 0, orders: 0, ordersAny: 0, revenue: 0, revenueSq: 0, claims: 0 });
});
