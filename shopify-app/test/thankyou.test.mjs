import assert from 'node:assert/strict';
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
import { writeFileSync } from 'node:fs';
writeFileSync(new URL('./.build.mjs', import.meta.url), out.outputFiles[0].text);
const mod = await import('./.build.mjs');
const sig = (value) => ({ value });
const fullApi = {
  shop: { myshopifyDomain: 'shoperks-dtpxf0et.myshopify.com' },
  orderConfirmation: sig({ order: { id: 'gid://shopify/OrderIdentity/7325187703064' }, number: 'ABC', isFirstOrder: true }),
  cost: { totalAmount: sig({ amount: 2499.4, currencyCode: 'INR' }) },
  discountCodes: sig([{ code: 'WELCOME10' }]),
  settings: sig({}),
};
test('collectContext reads signals', () => {
  assert.deepEqual(mod.collectContext(fullApi), { shop: 'shoperks-dtpxf0et.myshopify.com', order: '7325187703064', amount: '2499', currency: 'INR', code: 'WELCOME10' });
});
test('falls back to order number when id missing', () => {
  assert.equal(mod.collectContext({ orderConfirmation: sig({ number: 'K9X2' }) }).order, 'K9X2');
});
test('order not ready: portal still works, no beacon', () => {
  const u = mod.buildUrls(mod.collectContext({ shop: fullApi.shop, orderConfirmation: sig(undefined) }));
  assert.equal(u.portalUrl, 'https://www.shoperks.in/rewards.html?shop=shoperks-dtpxf0et.myshopify.com');
  assert.equal(u.logoUrl, 'https://www.shoperks.in/shoperks-badge.png');
});
test('empty / missing api never throws', () => {
  assert.equal(mod.toQuery(mod.collectContext(undefined)), '');
  assert.equal(mod.buildUrls(mod.collectContext({})).portalUrl, 'https://www.shoperks.in/rewards.html');
});
test('only non-PII params leave the store', () => {
  const q = new URLSearchParams(mod.toQuery(mod.collectContext(fullApi)));
  assert.deepEqual([...q.keys()].sort(), ['amount', 'code', 'currency', 'order', 'shop']);
});
test('beacon URL satisfies API validators', () => {
  const u = new URL(mod.buildUrls(mod.collectContext(fullApi)).logoUrl);
  assert.equal(u.pathname, '/functions/v1/api/px');
  assert.match(u.searchParams.get('order'), /^[\w-]+$/);
  assert.match(u.searchParams.get('shop'), /^[a-z0-9][a-z0-9.-]{2,254}\.[a-z]{2,}$/);
  assert.ok(Number(u.searchParams.get('amount')) > 0);
  assert.match(u.searchParams.get('currency'), /^[A-Z]{3}$/);
});
test('banner renders default copy and links', async () => {
  globalThis.shopify = fullApi;
  let root; const p = await import('preact');
  globalThis.document = { body: {} };
  // re-bundle trick: call entry with a patched render by rendering the component tree via the entry's render import
  const html = await new Promise(async (resolve) => {
    const realRender = p.render;
    // entry calls render(<PerksBanner/>, document.body); intercept via options hook
    const prev = p.options.vnode; let first;
    p.options.vnode = (v) => { if (!first && typeof v.type === 'function') first = v; prev && prev(v); };
    await mod.default().catch(() => {});
    p.options.vnode = prev;
    resolve(renderToString(h(first.type, first.props)));
  });
  assert.match(html, /<s-heading>This is your shopping reward/);
  assert.match(html, /href="https:\/\/www\.shoperks\.in\/rewards\.html\?shop=shoperks-dtpxf0et\.myshopify\.com&amp;order=7325187703064&amp;amount=2499&amp;currency=INR&amp;code=WELCOME10"/);
  assert.match(html, /target="_blank"/);
  assert.match(html, /src="https:\/\/uaokecumrzewyrtxzxov\.supabase\.co\/functions\/v1\/api\/px\?/);
  assert.match(html, /View my rewards →/);
  assert.doesNotMatch(html, /—/);
  // logo must have a real size or it renders blank in checkout
  assert.match(html, /<s-box inlineSize="40px" blockSize="40px"><s-image[^>]*inlineSize="fill"[^>]*aspectRatio="1"/);
});
test('merchant settings override copy', async () => {
  globalThis.shopify = { ...fullApi, settings: sig({ banner_title: 'Gift for you', cta_label: 'Open perks' }) };
  const p = await import('preact'); let first; const prev = p.options.vnode;
  p.options.vnode = (v) => { if (!first && typeof v.type === 'function') first = v; prev && prev(v); };
  await mod.default().catch(() => {});
  p.options.vnode = prev;
  const html = renderToString(h(first.type, first.props));
  assert.match(html, /Gift for you/); assert.match(html, /Open perks →/);
});

test('editor preview order (id 0) fires no beacon', () => {
  const ctx = mod.collectContext({ ...fullApi, orderConfirmation: sig({ order: { id: 'gid://shopify/OrderIdentity/0' } }) });
  assert.equal(ctx.order, '');
  assert.equal(mod.buildUrls(ctx).logoUrl, 'https://www.shoperks.in/shoperks-badge.png');
});
