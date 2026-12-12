// Playwright flows for the local e2e (started by e2e/run.sh). Each flow drives the real production SPA
// against the real admin handler, then checks that /offers for a fresh test order reflects the change.
import { createHmac } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const PW = process.env.PLAYWRIGHT_PATH || (existsSync('/opt/node-tools/node_modules/playwright') ? '/opt/node-tools/node_modules/playwright' : 'playwright');
const { chromium } = require(PW);
const BASE = process.env.E2E_BASE || 'http://127.0.0.1:4180';
const SHOP = 'e2e-glow-skin.myshopify.com';
const HOST2 = 'e2e-host-two.myshopify.com';
const CONSENT = '2026-12-01';
const WEBHOOK_SECRET = 'test-client-secret-not-real'; // FAKE_SECRET in supabase/tests/lib/fixtures.ts (test only)
const SHOTS = process.env.E2E_SHOTS_DIR || join(here, '../docs/v2/e2e/screenshots');
mkdirSync(SHOTS, { recursive: true });

let orderSeq = 81000;
async function offersForNewOrder() {
  const ing = await fetch(`${BASE}/api/ingest`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ storeType: 'shopify', shopDomain: SHOP, orderIdentifier: String(++orderSeq), amount: 1499, currency: 'INR' }),
  }).then((r) => r.json());
  const o = await fetch(`${BASE}/api/offers?pid=${encodeURIComponent(ing.pid)}`).then((r) => r.json());
  return { pid: ing.pid, names: o.offers.map((x) => x.brand.name), reason: o.reason ?? null, offers: o.offers };
}
const state = () => fetch(`${BASE}/__e2e/state`).then((r) => r.json());
function expectEq(actual, expected, what) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${what}: expected ${e}, got ${a}`);
}

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
// Fake App Bridge: the real script is on Shopify's CDN. The stub only provides idToken(), backed by a test
// endpoint that signs a short-lived ID token for the e2e shop with the test secret.
await ctx.route(/^https:\/\/cdn\.shopify\.com\/shopifycloud\/app-bridge\.js/, (r) =>
  r.fulfill({ status: 200, contentType: 'text/javascript', body:
    "window.shopify={idToken:()=>fetch('/__e2e/token').then(r=>r.text())," +
    // Update 2: Shopify's optional-scope prompt; the merchant approves and the fake token exchange then grants it.
    "scopes:{request:()=>fetch('/__e2e/grant-discounts').then(()=>({result:'granted-all'}))}};" }));
await ctx.route(/^https:\/\/admin\.shopify\.com\//, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: 'checkout editor (stub)' }));
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
const see = (t) => page.getByText(t, { exact: false }).first().waitFor({ timeout: 20000 });
const shot = (name) => page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });

const results = [];
async function flow(name, fn) {
  const t = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - t });
    console.log(`ok   ${name}`);
  } catch (e) {
    results.push({ name, ok: false, ms: Date.now() - t, error: String(e).split('\n')[0] });
    console.log(`FAIL ${name}: ${String(e).split('\n')[0]}`);
    await shot(`fail-${name.replace(/\W+/g, '-')}`).catch(() => {});
  }
}

await flow('onboarding: fresh install lands on category step, banner hidden (metafield false), no offers yet', async () => {
  await page.goto(`${BASE}/app/`);
  await see('What do you sell?');
  await shot('01-onboarding-category');
  expectEq((await offersForNewOrder()).reason, 'host_no_category', '/offers before a category');
  // Review H1: strictly opt-in banner. First /bootstrap writes {"enabled":false} until a category is saved.
  expectEq((await state()).metafields.map((m) => m.value), ['{"enabled":false}'], 'metafield after first open');
});

await flow('onboarding: "Skip for now" keeps the banner hidden (no enabled:true written)', async () => {
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await see('Add the banner to your Thank You page');
  expectEq((await state()).metafields.map((m) => m.value), ['{"enabled":false}'], 'metafield after skip');
  await page.getByRole('button', { name: 'Back' }).click();
  await see('What do you sell?');
});

await flow('onboarding: pick Skincare, offers start (same-category and uncategorised hidden)', async () => {
  await page.getByRole('button', { name: /Skincare/ }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await see('Add the banner to your Thank You page');
  await shot('02-onboarding-banner-waiting');
  const o = await offersForNewOrder();
  expectEq([...o.names].sort(), ['Alpha Apparel', 'Gamma Gifts', 'Sunrise Tea'], '/offers after category');
  expectEq((await state()).metafields.at(-1).value, '{"enabled":true}', 'banner switched on with the first category');
});

await flow('onboarding: checkout editor preview ping turns the banner step green, then live', async () => {
  // What the Thank You extension does inside the checkout editor: <image src=/api/px?shop&preview=1>.
  const px = await fetch(`${BASE}/api/px?shop=${SHOP}&preview=1`, { redirect: 'manual' });
  expectEq(px.status, 302, 'px status');
  await see('We can see your banner'); // the step polls /bootstrap every 5 s
  await shot('03-onboarding-banner-seen');
  await page.getByRole('button', { name: 'Continue' }).click();
  await see("You're all set");
  await shot('04-onboarding-done');
  const boot = await page.evaluate(async () => (await fetch('/api/admin/bootstrap', { headers: { Authorization: 'Bearer ' + (await window.shopify.idToken()) } })).json());
  expectEq([boot.onboarding.step, boot.onboarding.blockSeen, boot.health], [3, true, 'waiting'], 'bootstrap after onboarding');
});

await flow('offers page: brand list matches /offers (reason badges from the shared selector)', async () => {
  await page.goto(`${BASE}/app/offers`);
  await see('Beta Botanicals');
  await see('Hidden: sells like you');
  await see('Hidden: shop type not set yet');
  await shot('05-offers-page');
});

await flow('toggle offers off: metafield {"enabled":false} written, /offers says host_disabled', async () => {
  await page.getByRole('switch', { name: /Show partner offers to my buyers/ }).click();
  await see('Partner offers are off');
  await shot('06-offers-off');
  const s = await state();
  expectEq([s.metafields.at(-1).namespace, s.metafields.at(-1).key, s.metafields.at(-1).value], ['$app:shoperks', 'config', '{"enabled":false}'], 'metafield');
  const o = await offersForNewOrder();
  expectEq([o.names, o.reason], [[], 'host_disabled'], '/offers when off');
});

await flow('toggle offers on again: metafield {"enabled":true}, offers back', async () => {
  await page.getByRole('switch', { name: /Show partner offers to my buyers/ }).click();
  await see('Partner offers are on');
  expectEq((await state()).metafields.at(-1).value, '{"enabled":true}', 'metafield');
  expectEq([...(await offersForNewOrder()).names].sort(), ['Alpha Apparel', 'Gamma Gifts', 'Sunrise Tea'], '/offers when on');
});

await flow('block a brand: Gamma Gifts disappears from /offers', async () => {
  await page.getByRole('button', { name: 'Block Gamma Gifts' }).click();
  await see('Gamma Gifts blocked');
  await page.getByRole('button', { name: 'Unblock Gamma Gifts' }).waitFor();
  await shot('07-brand-blocked');
  expectEq([...(await offersForNewOrder()).names].sort(), ['Alpha Apparel', 'Sunrise Tea'], '/offers after block');
  const list = await page.evaluate(async () => (await fetch('/api/admin/host/brands?filter=all', { headers: { Authorization: 'Bearer ' + (await window.shopify.idToken()) } })).json());
  expectEq(list.find((b) => b.name === 'Gamma Gifts').reason, 'blocked', 'host/brands reason');
});

await flow('allow same-category shops: Beta Botanicals shows, always last', async () => {
  await page.getByRole('switch', { name: /Allow them anyway/ }).click();
  await see('Unsaved changes');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await see('Saved');
  await page.getByText('Showing', { exact: true }).first().waitFor();
  await shot('08-same-category-allowed');
  const o = await offersForNewOrder();
  expectEq([...o.names.slice(0, 2)].sort(), ['Alpha Apparel', 'Sunrise Tea'], 'first offers');
  expectEq(o.names.at(-1), 'Beta Botanicals', 'same-category brand last');
});

await flow('home: numbers from the rollup after a real order (impression, portal view, claim)', async () => {
  const order = '91001';
  await fetch(`${BASE}/api/px?shop=${SHOP}&order=${order}`, { redirect: 'manual' });
  const ing = await fetch(`${BASE}/api/ingest`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ storeType: 'shopify', shopDomain: SHOP, orderIdentifier: order, amount: 999, currency: 'INR' }) }).then((r) => r.json());
  await fetch(`${BASE}/api/track`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event: 'portal_view', pid: ing.pid }) });
  const offers = await fetch(`${BASE}/api/offers?pid=${ing.pid}`).then((r) => r.json());
  const claim = await fetch(`${BASE}/api/claim`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dealId: offers.offers[0].dealId, pid: ing.pid, email: 'buyer@example.com', consent: true, consentVersion: '2026-12-01' }) });
  expectEq(claim.status, 200, 'claim');
  await fetch(`${BASE}/__e2e/rollup`);
  await page.goto(`${BASE}/app/`);
  await see('Banner is live on your Thank You page');
  await see('Top partner offers');
  await page.getByText(offers.offers[0].brand.name).first().waitFor();
  await shot('09-home-with-numbers');
});

// ------------------------------------------------------------------------------------------------ Update 2 flows
const post = (path, body) => fetch(`${BASE}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const getJson = (path) => fetch(`${BASE}${path}`).then((r) => r.json());
const qry = (name, a) => getJson(`/__e2e/q/${name}?a=${encodeURIComponent(a)}`);
async function webhook(topic, shop, body) {
  const raw = JSON.stringify(body);
  const r = await fetch(`${BASE}/api/webhooks`, { method: 'POST', body: raw, headers: {
    'Content-Type': 'application/json', 'X-Shopify-Topic': topic, 'X-Shopify-Shop-Domain': shop,
    'X-Shopify-Webhook-Id': `e2e-${topic}-${body.id}-${Math.random()}`,
    'X-Shopify-Hmac-SHA256': createHmac('sha256', WEBHOOK_SECRET).update(raw).digest('base64') } });
  expectEq(r.status, 200, `webhook ${topic}`);
}
const orderBody = (id, o = {}) => ({ id, admin_graphql_api_id: `gid://shopify/Order/${id}`, created_at: new Date().toISOString(),
  currency: 'INR', total_price: '1499.00', current_total_price: '1499.00', financial_status: 'paid', cancelled_at: null,
  discount_codes: [], landing_site: '/', ...o });
let host2Seq = 7_100_000_000;
async function host2Order(amount = 1499) {
  const id = ++host2Seq;
  const ing = await post('/api/ingest', { storeType: 'shopify', shopDomain: HOST2, orderIdentifier: String(id), amount, currency: 'INR' }).then((r) => r.json());
  return { id, pid: ing.pid };
}
const claimBody = (pid, dealId, email, extra = {}) => ({ pid, dealId, email, name: 'E2E', consent: true, consentVersion: CONSENT, ...extra });
let glowDealId = null;
let buyer = null; // { pid, code, shopUrl, token }

await flow('U2 advertiser: turn on Publish offers (terms + learning consent), allow discount codes, brand, first offer', async () => {
  await page.goto(`${BASE}/app/my-offers`);
  await see('Publish your offers on other shops');
  await page.locator('#acc-terms').check();
  await page.locator('#acc-learning').check();
  await page.getByRole('button', { name: 'Turn on Publish offers' }).click();
  await see('One more step: allow discount codes');
  await page.getByRole('button', { name: 'Allow discount codes' }).click();
  await see('Brand details');
  const acc = await qry('acceptances', SHOP);
  expectEq(acc.map((a) => [a.doc, a.version, /^[0-9]+$/.test(a.accepted_by), a.revoked_at, /^[0-9a-f]{64}$/.test(a.text_sha256)]),
    [['advertiser_learning_consent', CONSENT, true, null, true], ['advertiser_terms', CONSENT, true, null, true]], 'acceptances (version + text hash)');
  await page.locator('#b-name').fill('Glow Skin Co');
  await page.locator('#b-website').fill(`https://glow-skin.example`);
  const skincare = page.getByRole('button', { name: /Skincare/ }).first();
  if ((await skincare.getAttribute('aria-pressed')) !== 'true') await skincare.click();
  await page.getByRole('button', { name: 'Save brand' }).click();
  await see('Create offer');
  expectEq((await state()).probes, 1, 'discount link probed right after the brand was saved');
  await page.getByRole('button', { name: 'Create offer' }).first().click();
  await see('Create offer');
  await page.locator('#f-value').fill('15');
  await page.getByRole('button', { name: 'Publish offer' }).click();
  await see('Shoperks checks the wording');
  await shot('20-u2-offer-pending-review');
  const offers = await page.evaluate(async () => (await fetch('/api/admin/advertiser/offers', { headers: { Authorization: 'Bearer ' + (await window.shopify.idToken()) } })).json());
  expectEq(offers.map((o) => [o.status, o.discountValue, o.validityDays, o.liftTest]), [['pending_review', 15, 21, false]], 'offer defaults (lift test not offered at launch: LIFT_TEST_AVAILABLE false)');
  glowDealId = Number(offers[0].id);
  // Shoperks approves the brand; the code pool job creates the cohort discount and imports codes on the fake store.
  await getJson('/__e2e/approve');
  for (let i = 0; i < 2; i++) await getJson('/__e2e/job/code_pool_refill');
  const s = await state();
  if (!s.discountCalls.includes('ShoperksCohortDiscount') || !s.discountCalls.includes('ShoperksBulkAdd')) throw new Error(`discount calls ${s.discountCalls}`);
  await page.reload();
  await see('Live');
  await shot('21-u2-offer-live');
});

await flow('U2 host order verified by webhook: claim waits (order_unverified) until orders/create arrives', async () => {
  const o = await host2Order();
  const offers = await getJson(`/api/offers?pid=${encodeURIComponent(o.pid)}`);
  const glow = offers.offers.find((x) => x.dealId === glowDealId);
  if (!glow) throw new Error(`Glow offer not served on host two: ${offers.offers.map((x) => x.brand.name)}`);
  expectEq([glow.mode, glow.validityDays, glow.discount.type, glow.discount.value], ['coupon', 21, 'percentage', 15], 'v2 offer shape');
  expectEq((await qry('serves', o.pid)).every((r) => r.token_ok && r.arm === 'coupon'), true, 'serves carry ref tokens (fn_record_serves_v2)');
  const early = await post('/api/claim', claimBody(o.pid, glowDealId, 'buyer.one@example.com'));
  expectEq([early.status, (await early.json()).error], [409, 'order_unverified'], 'claim before the webhook');
  await webhook('orders/create', HOST2, orderBody(o.id));
  expectEq((await qry('host_order', o.pid)).length, 1, 'host order stored by the webhook');
  buyer = { ...o };
});

await flow('U2 buyer claims a unique code: auto-apply link with code and token, consent version and hash stored', async () => {
  const r = await post('/api/claim', claimBody(buyer.pid, glowDealId, 'buyer.one@example.com'));
  const b = await r.json();
  expectEq(r.status, 200, 'claim');
  if (!/^[A-Z0-9-]{6,}$/.test(b.code ?? '')) throw new Error(`unique code ${b.code}`);
  expectEq(b.linkMode, 'auto', 'auto-apply link mode');
  const m = /^https:\/\/glow-skin\.example\/discount\/([^?]+)\?redirect=%2F%3Fsp%3D([0-9a-f]{16})$/.exec(b.shopUrl ?? '');
  if (!m || decodeURIComponent(m[1]) !== b.code) throw new Error(`auto-apply link ${b.shopUrl}`);
  const [a] = await qry('claim', buyer.pid);
  expectEq([a.status, a.consent_version, /^[0-9a-f]{64}$/.test(a.consent_sha256), !!a.verified_at, a.ref_token], ['claimed', CONSENT, true, true, m[2]], 'stored claim');
  if (Date.parse(b.expiresAt) < Date.now() + 21 * 86400e3) throw new Error(`expiry ${b.expiresAt} is less than 21 days away`);
  buyer = { ...buyer, code: b.code, token: m[2] };
});

await flow('U2 advertiser order with that code arrives by webhook: redemption confirmed, attributed by token and code', async () => {
  buyer.advOrder = 7_200_000_001;
  await webhook('orders/create', SHOP, orderBody(buyer.advOrder, { total_price: '2400.00', current_total_price: '2400.00',
    discount_codes: [{ code: buyer.code.toLowerCase(), amount: '360.00', type: 'percentage' }], landing_site: `/?sp=${buyer.token}&utm_source=x` }));
  expectEq((await qry('redemption', buyer.advOrder)).map((r) => r.status), ['confirmed'], 'redemption');
  expectEq((await qry('attributed', buyer.advOrder)).map((r) => [r.status, r.matched_by, r.arm]), [['confirmed', 'token_and_code', 'coupon']], 'attributed order');
  expectEq((await qry('claim', buyer.pid))[0].status, 'redeemed', 'claim redeemed');
});

await flow('U2 a full refund reverses the redemption and the attributed order', async () => {
  await webhook('refunds/create', SHOP, { id: 99001, order_id: buyer.advOrder, created_at: new Date().toISOString(),
    transactions: [{ amount: '2400.00', kind: 'refund', status: 'success', currency: 'INR' }] });
  expectEq((await qry('redemption', buyer.advOrder)).map((r) => [r.status, r.reverse_reason]), [['reversed', 'refunded_full']], 'redemption');
  expectEq((await qry('attributed', buyer.advOrder)).map((r) => [r.status, r.reverse_reason]), [['reversed', 'refunded_full']], 'attributed order');
});

await flow('U2 targeting: affinity boost and price-band hide agree between /offers and /host/brands', async () => {
  await getJson('/__e2e/seed-targeting');
  await getJson('/__e2e/flag?key=ranking_performance_terms&on=0'); // pure affinity x rotation for this check
  try {
    for (let i = 0; i < 6; i++) {
      const o = await offersForNewOrder(); // INR 1,499 from the URL: Pricey Perfume needs 20,000 (r > 6)
      expectEq(o.names[0], 'Halo Hair', 'affinity 3 ranks first');
      if (o.names.includes('Pricey Perfume')) throw new Error('price band should hide Pricey Perfume at INR 1,499');
    }
    const ing = await post('/api/ingest', { storeType: 'shopify', shopDomain: SHOP, orderIdentifier: String(++orderSeq) }).then((r) => r.json());
    const unknown = (await getJson(`/api/offers?pid=${encodeURIComponent(ing.pid)}`)).offers.map((x) => x.brand.name);
    if (!unknown.includes('Pricey Perfume')) throw new Error('amount unknown: price band must not apply');
    const list = await page.evaluate(async () => (await fetch('/api/admin/host/brands?filter=all', { headers: { Authorization: 'Bearer ' + (await window.shopify.idToken()) } })).json());
    const visible = list.filter((b) => b.visible).map((b) => b.name).sort();
    expectEq(visible, [...unknown].sort(), '/host/brands visible == /offers with amount unknown');
    expectEq([list.find((b) => b.name === 'Halo Hair').visible, list.find((b) => b.name === 'Pricey Perfume').reason ?? null], [true, null], 'brand view');
    await page.goto(`${BASE}/app/offers`);
    await see('Halo Hair');
    await shot('22-u2-targeting-brands');
  } finally {
    await getJson('/__e2e/flag?key=ranking_performance_terms&on=1');
  }
});

await flow('U2 reminder job queues exactly one mock email per claim and respects unsubscribe', async () => {
  await getJson('/__e2e/flag?key=expiry_reminders&on=1');
  const email = 'buyer.two@example.com';
  const o = await host2Order();
  await getJson(`/api/offers?pid=${encodeURIComponent(o.pid)}`);
  await webhook('orders/create', HOST2, orderBody(o.id));
  const r = await post('/api/claim', claimBody(o.pid, glowDealId, email, { reminder: true, reminderVersion: CONSENT }));
  expectEq(r.status, 200, 'claim with reminder');
  expectEq((await getJson('/__e2e/reminders-due')).due, 1, 'one reminder queued');
  for (let i = 0; i < 2; i++) await getJson('/__e2e/job/email_reminders');
  let box = await getJson('/__e2e/outbox');
  expectEq(box.sent.map((m) => m.to), [email], 'exactly one mock email after two runs');
  if (!/Code: /.test(box.sent[0].text) || box.sent[0].text.includes(HOST2)) throw new Error('reminder content');
  // The buyer unsubscribes with the one-click link from that email, then claims another offer with a reminder.
  const unsub = /^<([^>]+)>$/.exec(box.sent[0].headers['List-Unsubscribe'])[1];
  const t = new URL(unsub).searchParams.get('t');
  const u = await fetch(`${BASE}/api/unsubscribe?t=${encodeURIComponent(t)}`, { method: 'POST' });
  expectEq(u.status, 200, 'unsubscribe');
  const o2 = await host2Order();
  const offers2 = await getJson(`/api/offers?pid=${encodeURIComponent(o2.pid)}`);
  const other = offers2.offers.find((x) => x.dealId !== glowDealId);
  const r2 = await post('/api/claim', claimBody(o2.pid, other.dealId, email, { reminder: true, reminderVersion: CONSENT }));
  expectEq(r2.status, 200, 'second claim');
  await getJson('/__e2e/reminders-due');
  await getJson('/__e2e/job/email_reminders');
  box = await getJson('/__e2e/outbox');
  expectEq(box.sent.length, 1, 'no email after unsubscribe');
  expectEq(box.rows.map((x) => x.status), ['sent', 'skipped'], 'outbox rows');
  await getJson('/__e2e/flag?key=expiry_reminders&on=0');
});

await flow('U2 advertiser numbers (WP11): Home "My offers on other shops" and the offer results page with the lift report (WP21), no host names', async () => {
  // The first buyer opened the brand's store from the portal (shop_click, auto-apply link).
  const t = await post('/api/track', { event: 'shop_click', pid: buyer.pid, dealId: glowDealId, metadata: { mode: 'auto' } });
  expectEq(t.status, 201, 'shop_click');
  await getJson('/__e2e/rollup');
  const today = new Date().toISOString().slice(0, 10);
  const adminGet = (path) => page.evaluate(async (p) => (await fetch('/api/admin' + p, { headers: { Authorization: 'Bearer ' + (await window.shopify.idToken()) } })).json(), path);
  const adv = await adminGet(`/metrics?role=advertiser&groupBy=deal&from=${today}&to=${today}`);
  const row = adv.rows.find((r) => r.key === String(glowDealId));
  expectEq([row.claims, row.shopClicks, row.autoApplyShare, row.redemptions, row.reversals, row.attributedOrders],
    [2, 1, 1, 0, 1, 0], 'advertiser numbers for the Glow offer (refunded order: reversed, not counted)');
  const kinds = await adminGet(`/metrics?role=advertiser&groupBy=host_category&from=${today}&to=${today}`);
  for (const r of [adv, kinds]) if (/e2e-host-two|myshopify/.test(JSON.stringify(r))) throw new Error('host identifier in an advertiser response');
  await page.goto(`${BASE}/app/`);
  await page.getByRole('button', { name: 'My offers on other shops' }).click();
  await see('Where your buyers came from');
  await see('15% off at Glow Skin Co');
  await shot('23-u2-home-advertiser');
  await page.goto(`${BASE}/app/my-offers`);
  await page.getByRole('button', { name: 'Results for 15% off at Glow Skin Co' }).click();
  await see('Every buyer gets at least 21 days to use their code');
  await see('Codes for this week:');
  // Lift test is not offered at launch (admin-app/src/lib/features.ts), so the offer is not in a test and the
  // results page shows no lift report. The report itself is covered by admin-app/check.mjs screens u2/78 and u2/79.
  expectEq(await page.locator('#lift-report').count(), 0, 'no lift report for an offer outside the lift test');
  await shot('24-u2-offer-results');
});

await browser.close();
const passed = results.filter((r) => r.ok).length;
const realErrors = errors.filter((e) => !/Failed to load resource/.test(e));
if (realErrors.length) console.log('page errors:', realErrors.slice(0, 5));
console.log(`E2E_SUMMARY flows=${results.length} passed=${passed} failed=${results.length - passed}`);
process.exit(passed === results.length && !realErrors.length ? 0 : 1);
