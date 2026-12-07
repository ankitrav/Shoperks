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
  assert.equal(mod.isEnabled(undefined), false, 'no api: hidden (opt-in)');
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
// Review H1: strictly opt-in. Only an explicit {"enabled": true} shows the banner to buyers.
test('metafield is strictly opt-in: only {"enabled":true} is on', () => {
  assert.equal(mod.isEnabled({ appMetafields: sig([]) }), false, 'no metafield (v1 installs, setup not done) = hidden');
  assert.equal(mod.isEnabled({ appMetafields: sig(undefined) }), false, 'signal not loaded = hidden');
  assert.equal(mod.isEnabled({ appMetafields: config('{"enabled":true}') }), true);
  assert.equal(mod.isEnabled({ appMetafields: config({ enabled: true }) }), true, 'already parsed value');
  assert.equal(mod.isEnabled({ appMetafields: config('{"enabled":false}') }), false);
  assert.equal(mod.isEnabled({ appMetafields: config('false') }), false);
  assert.equal(mod.isEnabled({ appMetafields: config('true') }), false, 'bare true is not the contract');
  assert.equal(mod.isEnabled({ appMetafields: config('{"enabled":"true"}') }), false, 'string "true" is not true');
  assert.equal(mod.isEnabled({ appMetafields: config('{}') }), false);
  assert.equal(mod.isEnabled({ appMetafields: config('not json') }), false, 'unreadable config fails closed');
  assert.equal(mod.isEnabled({ appMetafields: config('{"enabled":true}', { key: 'other' }) }), false);
  assert.equal(mod.isEnabled({ appMetafields: config('{"enabled":true}', { namespace: '$app:someone-else' }) }), false);
  assert.equal(mod.configState({ appMetafields: sig([]) }), 'missing');
  assert.equal(mod.configState({ appMetafields: config('{"enabled":false}') }), 'off');
});
test('banner renders default copy, gift icon beacon and links', async () => {
  const html = await renderBanner({ ...fullApi, appMetafields: config('{"enabled":true}') });
  assert.match(html, /<s-heading>A thank-you gift for you/);
  assert.match(html, new RegExp(`href="https://www\\.shoperks\\.in/rewards\\.html\\?shop=${SHOP.replaceAll('.', '\\.')}&amp;order=7325187703064&amp;amount=2499&amp;currency=INR"`));
  assert.match(html, /target="_blank"/);
  assert.match(html, /src="https:\/\/uaokecumrzewyrtxzxov\.supabase\.co\/functions\/v1\/api\/px\?shop=[^"&]+&amp;order=7325187703064"/);
  assert.match(html, /Claim my gift →/);
  assert.doesNotMatch(html, /\u2014/);
  assert.doesNotMatch(html, /WELCOME10/);
  // logo must have a real size or it renders blank in checkout
  assert.match(html, /<s-box inlineSize="40px" blockSize="40px"><s-image[^>]*inlineSize="fill"[^>]*aspectRatio="1"/);
});
test('no Shoperks branding in checkout (gift icon, no badge, no alt text)', async () => {
  const html = await renderBanner({ ...fullApi, appMetafields: config('{"enabled":true}') });
  assert.ok(html.length > 0);
  assert.doesNotMatch(html, /shoperks-badge/);
  assert.doesNotMatch(html, /alt="Shoperks"/i);
  assert.doesNotMatch(SRC, /shoperks-badge/);
});
test('banner renders nothing when the merchant turned offers off', async () => {
  const html = await renderBanner({ ...fullApi, appMetafields: config('{"enabled":false}') });
  assert.equal(html, '');
});

test('banner renders nothing for buyers when there is no metafield (v1 install, setup not finished)', async () => {
  assert.equal(await renderBanner(fullApi), '');
  assert.equal(await renderBanner({ ...fullApi, appMetafields: sig([]) }), '');
  assert.equal(await renderBanner({ ...fullApi, appMetafields: config('garbage') }), '');
});

const editorApi = { ...fullApi, extension: { ...fullApi.extension, editor: { type: 'checkout' } } };

test('checkout editor, shop not live (offers off): banner still renders, marked preview only, and pings preview', async () => {
  const html = await renderBanner({ ...editorApi, appMetafields: config('{"enabled":false}') });
  assert.match(html, /Preview only\. Buyers do not see this banner until you finish setup/);
  assert.match(html, /<s-heading>A thank-you gift for you/);
  assert.match(html, /src="https:\/\/uaokecumrzewyrtxzxov\.supabase\.co\/functions\/v1\/api\/px\?shop=[^"&]+&amp;preview=1"/);
  assert.doesNotMatch(html, /order=7325187703064&amp;preview|px\?[^"]*order=/);
});

// STAGING.md 4.1: no metafield yet means the environment is unknown, so the editor preview uses the plain
// icon and sends no ping (a fresh staging store never calls the production API).
test('checkout editor, no metafield yet: preview with the plain icon, no ping, no order context', async () => {
  for (const appMetafields of [undefined, sig([]), config('garbage'), config('true')]) {
    const html = await renderBanner({ ...editorApi, appMetafields });
    assert.match(html, /Preview only\. Buyers do not see this banner until you finish setup/);
    assert.match(html, new RegExp(`src="${ICON.replaceAll('.', '\\.')}"`));
    assert.doesNotMatch(html, /supabase\.co/);
    assert.match(html, /href="https:\/\/www\.shoperks\.in\/rewards\.html"/, 'portal link without shop or order');
  }
});

test('checkout editor placeholder order (id 0) also counts as preview', async () => {
  const html = await renderBanner({ ...fullApi, appMetafields: config('{"enabled":false}'), orderConfirmation: sig({ order: { id: 'gid://shopify/OrderIdentity/0' } }) });
  assert.match(html, /Preview only/);
  assert.match(html, /preview=1/);
});

test('checkout editor, shop live: preview note says buyers see it', async () => {
  const html = await renderBanner({ ...editorApi, appMetafields: config('{"enabled":true}') });
  assert.match(html, /Preview\. Buyers see this banner on the Thank You page\./);
});

test('real Thank You page never shows the preview note', async () => {
  const html = await renderBanner({ ...fullApi, appMetafields: config('{"enabled":true}') });
  assert.doesNotMatch(html, /Preview/);
  assert.doesNotMatch(mod.previewNote(true) + mod.previewNote(false), /\u2014/);
});
test("5.6.3 fallback: default copy is the store's own gift, never partner brands", async () => {
  const html = await renderBanner({ ...fullApi, shop: { ...fullApi.shop, name: sig('Pahadi Threads') }, appMetafields: config('{"enabled":true}') });
  assert.match(html, /<s-heading>A thank-you gift from Pahadi Threads 🎁<\/s-heading>/);
  assert.match(html, /Your gift is ready to claim\./);
  assert.doesNotMatch(html, /partner|brand|offer|advert/i);
  assert.equal(mod.shopName({ shop: { name: '  Long ' + 'x'.repeat(80) } }).length, 60);
  assert.equal(mod.shopName({ shop: { myshopifyDomain: SHOP } }), '', 'never falls back to the myshopify domain');
  const c = mod.bannerCopy({}, '');
  assert.doesNotMatch(c.title + c.body + c.cta, /partner|brand|offer/i);
});
test('merchant settings override copy', async () => {
  const html = await renderBanner({ ...fullApi, appMetafields: config('{"enabled":true}'), settings: sig({ banner_title: 'Gift for you', cta_label: 'Open perks' }) });
  assert.match(html, /Gift for you/); assert.match(html, /Open perks →/);
});
test('extension toml: zero capabilities, declares the config metafield', () => {
  assert.doesNotMatch(TOML, /^\s*\[[^\]]*capabilities[^\]]*\]|network_access\s*=/m);
  assert.match(TOML, /\[\[extensions\.metafields\]\]\s*\n\s*namespace = "\$app:shoperks"\s*\n\s*key = "config"/);
  assert.doesNotMatch(SRC, /\bfetch\(/);
  assert.doesNotMatch(TOML + SRC, /\u2014/);
});

// WP15 / STAGING.md 4.1: endpoint table keyed by the metafield `env`, fail closed on anything unknown.
const STG = { api: 'https://abcdefghijklmnopqrst.supabase.co/functions/v1', portal: 'https://shoperks-staging.vercel.app/rewards.html',
  icon: 'https://shoperks-staging.vercel.app/gift-icon.png' };
const filled = { prod: mod.ENDPOINTS.prod, staging: STG };

test('endpoint table: prod entry is the production backend, staging entry has no production identifier', () => {
  assert.deepEqual(mod.ENDPOINTS.prod, { api: 'https://uaokecumrzewyrtxzxov.supabase.co/functions/v1',
    portal: 'https://www.shoperks.in/rewards.html', icon: ICON });
  assert.equal(mod.endpointsValid(mod.ENDPOINTS.prod), true);
  const stg = JSON.stringify(mod.ENDPOINTS.staging);
  assert.doesNotMatch(stg, /uaokecumrzewyrtxzxov|www\.shoperks\.in|f8fafa2631a520fdb037fa9649af2d95/);
  assert.equal(Object.keys(mod.ENDPOINTS).sort().join(), 'prod,staging');
});
test('unfilled staging placeholder is invalid (staging config renders nothing until filled)', () => {
  if (/STAGING_SUPABASE_REF/.test(mod.ENDPOINTS.staging.api)) assert.equal(mod.endpointsFor('staging'), null);
  else assert.equal(mod.endpointsValid(mod.ENDPOINTS.staging), true, 'filled entry must be complete');
  assert.equal(mod.endpointsValid({ ...STG, api: 'https://STAGING_SUPABASE_REF.supabase.co/functions/v1' }), false);
  assert.equal(mod.endpointsValid({ ...STG, portal: 'http://shoperks-staging.vercel.app/rewards.html' }), false);
});
test('no env key uses prod; "staging" uses staging; anything else is null', () => {
  assert.equal(mod.endpointsFor(undefined, filled), mod.ENDPOINTS.prod);
  assert.equal(mod.endpointsFor('staging', filled), STG);
  for (const env of ['prod', 'production', 'other', 'Staging', '', null, 0, true, {}, ['staging'], '__proto__', 'toString', 'constructor']) {
    assert.equal(mod.endpointsFor(env, filled), null, `env ${JSON.stringify(env)}`);
  }
});
test('readConfig picks the endpoints from the metafield env', () => {
  const rc = (v) => mod.readConfig({ appMetafields: config(v) }, filled);
  assert.deepEqual(rc('{"enabled":true}'), { state: 'on', env: 'prod', endpoints: mod.ENDPOINTS.prod });
  assert.deepEqual(rc('{"enabled":true,"env":"staging"}'), { state: 'on', env: 'staging', endpoints: STG });
  assert.deepEqual(rc('{"enabled":false,"env":"staging"}'), { state: 'off', env: 'staging', endpoints: STG });
  assert.deepEqual(rc('{"enabled":true,"env":"other"}'), { state: 'invalid', env: 'other', endpoints: null });
  assert.equal(rc('{"enabled":true,"env":null}').state, 'invalid');
  assert.equal(rc('{"enabled":true,"env":"prod"}').state, 'invalid', 'only a missing key means prod');
  assert.equal(rc('{"env":"staging"}').state, 'off');
  assert.equal(mod.readConfig({ appMetafields: sig([]) }, filled).state, 'missing');
  assert.equal(mod.isEnabled({ appMetafields: config('{"enabled":true,"env":"other"}') }), false);
});

async function renderWith(table, api) {
  const saved = { ...mod.ENDPOINTS };
  Object.assign(mod.ENDPOINTS, table);
  try { return await renderBanner(api); } finally { Object.assign(mod.ENDPOINTS, saved); }
}
test('buyer page with env:"staging": every URL is staging, nothing points at production', async () => {
  const html = await renderWith(filled, { ...fullApi, appMetafields: config('{"enabled":true,"env":"staging"}') });
  assert.match(html, /src="https:\/\/abcdefghijklmnopqrst\.supabase\.co\/functions\/v1\/api\/px\?shop=[^"&]+&amp;order=7325187703064"/);
  assert.match(html, /href="https:\/\/shoperks-staging\.vercel\.app\/rewards\.html\?shop=/);
  assert.doesNotMatch(html, /uaokecumrzewyrtxzxov|www\.shoperks\.in/);
});
test('buyer page with no env key: production endpoints (what the production admin writes today)', async () => {
  const html = await renderWith(filled, { ...fullApi, appMetafields: config('{"enabled":true}') });
  assert.match(html, /src="https:\/\/uaokecumrzewyrtxzxov\.supabase\.co\/functions\/v1\/api\/px\?/);
  assert.match(html, /href="https:\/\/www\.shoperks\.in\/rewards\.html\?shop=/);
  assert.doesNotMatch(html, /abcdefghijklmnopqrst|vercel\.app/);
});
test('unknown env renders nothing, for buyers and in the checkout editor (fail closed)', async () => {
  for (const v of ['{"enabled":true,"env":"other"}', '{"enabled":false,"env":"dev"}', '{"enabled":true,"env":""}']) {
    assert.equal(await renderWith(filled, { ...fullApi, appMetafields: config(v) }), '', v);
    assert.equal(await renderWith(filled, { ...editorApi, appMetafields: config(v) }), '', `editor ${v}`);
  }
});
test('env:"staging" with the placeholder still unfilled renders nothing', async () => {
  const unfilled = { staging: { ...STG, api: 'https://STAGING_SUPABASE_REF.supabase.co/functions/v1' } };
  assert.equal(await renderWith(unfilled, { ...fullApi, appMetafields: config('{"enabled":true,"env":"staging"}') }), '');
  assert.equal(await renderWith(unfilled, { ...editorApi, appMetafields: config('{"enabled":true,"env":"staging"}') }), '');
});
test('editor preview on a staging store pings the staging api', async () => {
  const html = await renderWith(filled, { ...editorApi, appMetafields: config('{"enabled":false,"env":"staging"}') });
  assert.match(html, /src="https:\/\/abcdefghijklmnopqrst\.supabase\.co\/functions\/v1\/api\/px\?shop=[^"&]+&amp;preview=1"/);
});
