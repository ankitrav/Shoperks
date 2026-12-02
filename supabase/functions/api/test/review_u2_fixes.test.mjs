// Pure tests for the Update 2 review fixes (docs/v2/review/REVIEW_U2.md): selection (H1 union, M2 arms), the H2 JIT
// fail-safe, the lift report under repeated looks (L3), the portal referrer policy (M5) and legacy files (L8).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import {
  assignArm, brandRuleReason, competitorCategories, effectiveSettings, isDealClaimable, orderArms, selectOffers, targetingFrom,
} from '../lib/selection.ts';
import { jitFactsMatch } from '../lib/verify.ts';
import { liftReport, newcombe, Z95 } from '../lib/lift.ts';

const NOW = new Date().toISOString();
const day = (d) => new Date(Date.now() + d * 86_400_000).toISOString();
const ON = targetingFrom({ flags: { lift_test: true } });

function cand(dealId, o = {}) {
  return {
    dealId, brandId: dealId, title: 't', description: '', image: '', category: null, isActive: true, status: 'live',
    startTime: day(-1), endTime: day(60), validTill: day(60), allocatedCount: 0, maxAllocations: 100, minOrderAmount: 0,
    codeMode: 'shared', availableCodes: 0, currency: 'INR', redeemMinSubtotal: 0, liftTest: true, liftControlBp: 2000,
    brand: { id: dealId, name: `b${dealId}`, tagline: null, logo: '', website: `https://b${dealId}.example`, isActive: true,
      reviewStatus: 'approved', categories: [`cat_${dealId}`], isDemo: false, shopId: null, storeIdentifier: null,
      advertiserInstalled: true, budgetOk: true },
    stats: { serves30d: 0, claims30d: 0, claims90d: 0, redemptions90d: 0, serves24h: 0 },
    ...o,
  };
}
const ctx = (candidates, o = {}) => ({
  now: NOW, order: { pid: o.pid ?? 'p', shop: 'h.example', orderId: '1', amount: null, currency: 'INR' },
  host: { id: 1, domain: 'h.example', uninstalledAt: null, categories: ['fashion_apparel'], isDevStore: false, canVerifyOrders: true },
  settings: null, blockedCategories: o.blocked ?? [], rules: {}, hostOrder: null, claimed: null, candidates,
  flags: { lift_test: true }, serveArms: o.serveArms ?? {},
});

// ------------------------------------------------------------------------------------------------ H1
test('H1: competitor rules use live plus pending categories; the pending set can only hide more', () => {
  const settings = effectiveSettings(null);
  const c = ctx([]);
  const b = { id: 1, categories: ['fashion_apparel'], competitorCategories: ['fashion_apparel', 'footwear'] };
  assert.equal(brandRuleReason(b, c, settings), 'same_category');
  assert.equal(brandRuleReason({ id: 1, categories: ['footwear'], competitorCategories: ['footwear', 'fashion_apparel'] }, c, settings),
    'same_category', 'a pending apparel category hides the brand at once');
  assert.equal(brandRuleReason({ id: 1, categories: ['gifts'], competitorCategories: ['gifts', 'pets'] }, ctx([], { blocked: ['pets'] }), settings),
    'blocked_category');
  assert.equal(brandRuleReason({ id: 1, categories: ['gifts'] }, c, settings), null, 'no pending change: live categories');
  // A pending list can never remove a live category (defensive: the live list is always included).
  assert.deepEqual(competitorCategories({ categories: ['fashion_apparel'], competitorCategories: ['footwear'] }).sort(),
    ['fashion_apparel', 'footwear']);
  // Selection: tier and visibility follow the union.
  const d = cand(5, { brand: { ...cand(5).brand, categories: ['gifts'], competitorCategories: ['gifts', 'fashion_apparel'] } });
  assert.equal(selectOffers(ctx([d])).offers.length, 0);
});

// ------------------------------------------------------------------------------------------------ M2
test('M2: no order is ever left without a claimable offer, over many pids and offer counts', () => {
  for (let n = 1; n <= 4; n++) {
    const deals = Array.from({ length: n }, (_, i) => cand(10 + i, { liftControlBp: 2000 }));
    for (let i = 0; i < 3000; i++) {
      const s = selectOffers(ctx(deals, { pid: `pid-${n}-${i}` }));
      assert.ok(s.offers.some((o) => o.mode === 'coupon'), `n=${n} pid ${i}`);
      // An excluded offer is always shown as a coupon.
      for (const id of s.liftExcluded) assert.equal(s.offers.find((o) => o.dealId === id).mode, 'coupon');
      if (n === 1) assert.deepEqual(s.liftExcluded, [10], 'a lone offer is never in the test');
    }
  }
});

test('M2: being in the test never depends on a lift bucket (the included arms keep the control share)', () => {
  const a = cand(1), b = cand(2);
  let inLink = 0, inCoupon = 0, ownLink = 0, ownCoupon = 0, links = 0, included = 0;
  for (let i = 0; i < 40000; i++) {
    const pid = `ind-${i}`;
    const s = selectOffers(ctx([a, b], { pid }));
    const ex = new Set(s.liftExcluded);
    assert.equal(ex.size, 1, 'two in-test offers: exactly the best-ranked one is excluded');
    assert.equal(s.liftExcluded[0], s.offers[0].dealId);
    const own = assignArm(pid, a, ON);
    const inc = !ex.has(1);
    if (own === 'link') { ownLink++; if (inc) inLink++; } else { ownCoupon++; if (inc) inCoupon++; }
    if (inc) {
      included++;
      const m = s.offers.find((o) => o.dealId === 1).mode;
      assert.equal(m, own, 'an included offer keeps its own assignment');
      if (m === 'link') links++;
    }
  }
  assert.ok(Math.abs(inLink / ownLink - inCoupon / ownCoupon) < 0.03, `${inLink / ownLink} vs ${inCoupon / ownCoupon}`);
  assert.ok(Math.abs(links / included - 0.2) < 0.01, `link share among included ${links / included}`);
  // A third offer outside the test makes both test offers included.
  const s3 = selectOffers(ctx([a, b, cand(3, { liftTest: false })], { pid: 'x' }));
  assert.deepEqual(s3.liftExcluded, []);
});

test('M2: stored arms win; a claim before /offers sees the arm /offers would give', () => {
  const a = cand(1);
  let checked = 0;
  for (let i = 0; i < 2000; i++) {
    const pid = `st-${i}`;
    // Lone offer: never link, so always claimable even if its own bucket says link.
    assert.equal(isDealClaimable(ctx([a], { pid }), 1).ok, true);
    if (assignArm(pid, a, ON) === 'link') {
      checked++;
      // A stored link with nothing else to claim is released as a coupon (re-review R2); next to a coupon it stays link.
      assert.equal(isDealClaimable(ctx([a], { pid, serveArms: { 1: 'link' } }), 1).ok, true);
      assert.equal(isDealClaimable(ctx([a, cand(2, { liftTest: false })], { pid, serveArms: { 1: 'link' } }), 1).reason, 'lift_link',
        'stored link wins');
      const both = ctx([a, cand(2, { liftTest: false })], { pid });
      assert.equal(isDealClaimable(both, 1).reason, 'lift_link');
      assert.equal(selectOffers(both).offers.find((o) => o.dealId === 1).mode, 'link');
    }
  }
  assert.ok(checked > 100);
});

// ------------------------------------------------------------------------------------------------ H2
test('H2 fail-safe: a JIT order is trusted only when recent and (same currency) with a matching total', () => {
  const now = Date.parse('2026-12-02T12:00:00Z');
  const f = (x) => ({ id: '1', pid: 'p', createdAt: '2026-12-02T11:00:00Z', currency: 'INR', totalPrice: '1499.00', ...x });
  assert.equal(jitFactsMatch(f({}), { amount: 1499, currency: 'INR' }, now), null);
  assert.equal(jitFactsMatch(f({}), { amount: 1500, currency: 'INR' }, now), null, 'rounded Thank You amount');
  assert.equal(jitFactsMatch(f({}), { amount: 150, currency: 'inr' }, now), 'amount');
  assert.equal(jitFactsMatch(f({}), { amount: 18, currency: 'USD' }, now), null, 'presentment currency differs: no compare');
  assert.equal(jitFactsMatch(f({}), { amount: null, currency: null }, now), null);
  assert.equal(jitFactsMatch(f({ createdAt: '2026-10-01T00:00:00Z' }), null, now), 'stale');
  assert.equal(jitFactsMatch(f({ createdAt: null }), null, now), 'no_created_at');
});

// ------------------------------------------------------------------------------------------------ L3
test('L3: a difference that is "clear" at 95% but not at 99% is reported as no clear difference', () => {
  const arm = (serves, orders) => ({ serves, orders, ordersAny: orders, revenue: orders * 1000, revenueSq: orders * 1.2e6, claims: 0 });
  const c = arm(20000, 300), l = arm(2000, 17);
  const at95 = newcombe(300, 20000, 17, 2000, Z95);
  assert.ok(at95.lo > 0, 'would have been called a result at 95%');
  const r = liftReport(c, l);
  assert.equal(r.status, 'no_clear_difference');
  assert.ok(r.limits.some((x) => /99% range/.test(x)), 'the report says it updates continuously');
});

// ------------------------------------------------------------------------------------------------ M5, L8
const PORTAL = new URL('../../../../portal-site/', import.meta.url);

test('M5: portal pages send no referrer, and every outbound link carries noreferrer', () => {
  for (const f of ['rewards.html', 'unsubscribe.html', 'rewards-privacy.html']) {
    const html = readFileSync(new URL(f, PORTAL), 'utf8');
    const doc = new JSDOM(html).window.document;
    assert.equal(doc.querySelector('meta[name="referrer"]')?.getAttribute('content'), 'no-referrer', f);
  }
  const src = readFileSync(new URL('rewards.html', PORTAL), 'utf8');
  const blanks = src.match(/target="_blank"[^>]*/g) ?? [];
  assert.ok(blanks.length >= 3);
  for (const b of blanks) assert.match(b, /rel="noopener noreferrer"/);
  const vercel = JSON.parse(readFileSync(new URL('vercel.json', PORTAL), 'utf8'));
  for (const s of ['/rewards.html', '/rewards', '/unsubscribe.html', '/rewards-privacy.html']) {
    const h = vercel.headers.find((x) => x.source === s);
    assert.equal(h?.headers.find((x) => x.key === 'Referrer-Policy')?.value, 'no-referrer', s);
  }
});

test('L8: no legacy v1 portal files and no em dash in any portal page', () => {
  const walk = (u) => readdirSync(u, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(new URL(e.name + '/', u)) : [new URL(e.name, u)]);
  const files = walk(PORTAL).filter((u) => /\.html$/.test(u.pathname));
  assert.ok(!files.some((u) => /\/rewards\/(index|privacy)\.html$/.test(u.pathname)));
  for (const u of files) assert.doesNotMatch(readFileSync(u, 'utf8'), /\u2014/, u.pathname);
});
