import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { build } from 'esbuild';
import { h } from 'preact';
import renderToString from 'preact-render-to-string';

// Bundle the extension for Node, stubbing the side-effect Shopify import and capturing the root vnode.
const out = await build({
  entryPoints: ['extensions/thank-you-perks/src/ThankYou.jsx'], bundle: true, write: false, format: 'esm',
  platform: 'node', jsx: 'automatic', jsxImportSource: 'preact', external: ['preact', 'preact/*'],
  plugins: [{ name: 'stub', setup(b) { b.onResolve({ filter: /^@shopify\/ui-extensions\/preact$/ }, () => ({ path: 'x', namespace: 'stub' })); b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: '' })); } }],
});
writeFileSync(new URL('./.build.mjs', import.meta.url), out.outputFiles[0].text);
const mod = await import('./.build.mjs');
const SRC = readFileSync('extensions/thank-you-perks/src/ThankYou.jsx', 'utf8');
const TOML = readFileSync('extensions/thank-you-perks/shopify.extension.toml', 'utf8');

const sig = (value) => ({ value });
const SHOP = 'shoperks-dtpxf0et.myshopify.com';
const PX = 'https://uaokecumrzewyrtxzxov.supabase.co/functions/v1/api/px';
const ICON = 'https://www.shoperks.in/gift-icon.png';
const config = (value, extra = {}) => sig([{ target: { type: 'shop', id: 'gid://shopify/Shop/1' },
  metafield: { namespace: '$app:shoperks', key: 'config', type: 'json', value, valueType: 'json_string', ...extra } }]);
const fullApi = {
  shop: { myshopifyDomain: SHOP },
  orderConfirmation: sig({ order: { id: 'gid://shopify/OrderIdentity/7325187703064' }, number: 'ABC', isFirstOrder: true }),
  cost: { totalAmount: sig({ amount: 2499.4, currencyCode: 'INR' }) },
  discountCodes: sig([{ code: 'WELCOME10' }]),
  settings: sig({}),
  extension: { target: 'purchase.thank-you.block.render' },
};

// Render the banner component the entry point mounts, with `shopify` set to api.
async function renderBanner(api) {
  globalThis.shopify = api;
  globalThis.document = { body: {} };
  const p = await import('preact'); let first; const prev = p.options.vnode;
  p.options.vnode = (v) => { if (!first && typeof v.type === 'function') first = v; prev && prev(v); };
  await mod.default().catch(() => {});
  p.options.vnode = prev;
  return renderToString(h(first.type, first.props));
}

test('collectContext reads signals (no discount code collected)', () => {
  assert.deepEqual(mod.collectContext(fullApi), { shop: SHOP, order: '7325187703064', amount: '2499', currency: 'INR', preview: false });
});
test('falls back to order number when id missing', () => {
  assert.equal(mod.collectContext({ orderConfirmation: sig({ number: 'K9X2' }) }).order, 'K9X2');
});
test('order not ready on a real page: portal still works, plain icon, no beacon', () => {
  const u = mod.buildUrls(mod.collectContext({ shop: fullApi.shop, orderConfirmation: sig(undefined) }));
  assert.equal(u.portalUrl, `https://www.shoperks.in/rewards.html?shop=${SHOP}`);
  assert.equal(u.logoUrl, ICON);
});
test('empty / missing api never throws', () => {
  assert.equal(mod.toQuery(mod.collectContext(undefined)), '');
  assert.equal(mod.buildUrls(mod.collectContext({})).portalUrl, 'https://www.shoperks.in/rewards.html');
  assert.equal(mod.buildUrls(mod.collectContext({})).logoUrl, ICON);
  assert.equal(mod.isEnabled(undefined), true);
});
test('portal link carries only shop, order, total and currency', () => {
  const q = new URLSearchParams(mod.toQuery(mod.collectContext(fullApi)));
  assert.deepEqual([...q.keys()].sort(), ['amount', 'currency', 'order', 'shop']);
});
test('beacon sends shop and order only, satisfying API validators', () => {
  const u = new URL(mod.buildUrls(mod.collectContext(fullApi)).logoUrl);
  assert.equal(`${u.origin}${u.pathname}`, PX);
  assert.deepEqual([...u.searchParams.keys()].sort(), ['order', 'shop']);
  assert.match(u.searchParams.get('order'), /^[\w-]+$/);
  assert.match(u.searchParams.get('shop'), /^[a-z0-9][a-z0-9.-]{2,254}\.[a-z]{2,}$/);
});
test('editor preview order (id 0) sends a preview ping, never an order', () => {
  const ctx = mod.collectContext({ ...fullApi, orderConfirmation: sig({ order: { id: 'gid://shopify/OrderIdentity/0' } }) });
  assert.equal(ctx.order, '');
  assert.equal(ctx.preview, true);
  const u = new URL(mod.buildUrls(ctx).logoUrl);
  assert.equal(`${u.origin}${u.pathname}`, PX);
  assert.deepEqual(Object.fromEntries(u.searchParams), { shop: SHOP, preview: '1' });
});
test('checkout editor (extension.editor set) pings preview even with a sample order', () => {
  const api = { ...fullApi, extension: { ...fullApi.extension, editor: { type: 'checkout' } } };
  const u = new URL(mod.buildUrls(mod.collectContext(api)).logoUrl);
  assert.equal(u.searchParams.get('preview'), '1');
  assert.equal(u.searchParams.get('order'), null);
});
test('metafield on/off parsing', () => {
  assert.equal(mod.isEnabled({ appMetafields: sig([]) }), true, 'no metafield = on (older installs)');
  assert.equal(mod.isEnabled({ appMetafields: config('{"enabled":true}') }), true);
  assert.equal(mod.isEnabled({ appMetafields: config('{"enabled":false}') }), false);
  assert.equal(mod.isEnabled({ appMetafields: config('false') }), false);
  assert.equal(mod.isEnabled({ appMetafields: config('not json') }), true, 'unreadable config fails open');
  assert.equal(mod.isEnabled({ appMetafields: config('{"enabled":false}', { key: 'other' }) }), true);
  assert.equal(mod.isEnabled({ appMetafields: config('{"enabled":false}', { namespace: '$app:someone-else' }) }), true);
});
test('banner renders default copy, gift icon beacon and links', async () => {
  const html = await renderBanner({ ...fullApi, appMetafields: config('{"enabled":true}') });
  assert.match(html, /<s-heading>This is your shopping reward/);
  assert.match(html, new RegExp(`href="https://www\\.shoperks\\.in/rewards\\.html\\?shop=${SHOP.replaceAll('.', '\\.')}&amp;order=7325187703064&amp;amount=2499&amp;currency=INR"`));
  assert.match(html, /target="_blank"/);
  assert.match(html, /src="https:\/\/uaokecumrzewyrtxzxov\.supabase\.co\/functions\/v1\/api\/px\?shop=[^"&]+&amp;order=7325187703064"/);
  assert.match(html, /View my rewards →/);
  assert.doesNotMatch(html, /\u2014/);
  assert.doesNotMatch(html, /WELCOME10/);
  // logo must have a real size or it renders blank in checkout
  assert.match(html, /<s-box inlineSize="40px" blockSize="40px"><s-image[^>]*inlineSize="fill"[^>]*aspectRatio="1"/);
});
test('no Shoperks branding in checkout (gift icon, no badge, no alt text)', async () => {
  const html = await renderBanner(fullApi);
  assert.doesNotMatch(html, /shoperks-badge/);
  assert.doesNotMatch(html, /alt="Shoperks"/i);
  assert.doesNotMatch(SRC, /shoperks-badge/);
});
test('banner renders nothing when the merchant turned offers off', async () => {
  const html = await renderBanner({ ...fullApi, appMetafields: config('{"enabled":false}') });
  assert.equal(html, '');
});
test('merchant settings override copy', async () => {
  const html = await renderBanner({ ...fullApi, settings: sig({ banner_title: 'Gift for you', cta_label: 'Open perks' }) });
  assert.match(html, /Gift for you/); assert.match(html, /Open perks →/);
});
test('extension toml: zero capabilities, declares the config metafield', () => {
  assert.doesNotMatch(TOML, /^\s*\[[^\]]*capabilities[^\]]*\]|network_access\s*=/m);
  assert.match(TOML, /\[\[extensions\.metafields\]\]\s*\n\s*namespace = "\$app:shoperks"\s*\n\s*key = "config"/);
  assert.doesNotMatch(SRC, /\bfetch\(/);
  assert.doesNotMatch(TOML + SRC, /\u2014/);
});
