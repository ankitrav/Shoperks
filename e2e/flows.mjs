// Playwright flows for the local e2e (started by e2e/run.sh). Each flow drives the real production SPA
// against the real admin handler, then checks that /offers for a fresh test order reflects the change.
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
  r.fulfill({ status: 200, contentType: 'text/javascript', body: "window.shopify={idToken:()=>fetch('/__e2e/token').then(r=>r.text())};" }));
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

await browser.close();
const passed = results.filter((r) => r.ok).length;
const realErrors = errors.filter((e) => !/Failed to load resource/.test(e));
if (realErrors.length) console.log('page errors:', realErrors.slice(0, 5));
console.log(`E2E_SUMMARY flows=${results.length} passed=${passed} failed=${results.length - passed}`);
process.exit(passed === results.length && !realErrors.length ? 0 : 1);
