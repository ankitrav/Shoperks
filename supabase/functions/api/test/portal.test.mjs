// portal-site/rewards.html: already-claimed state and optional amount (jsdom, fetch stubbed).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';

const HTML = readFileSync(new URL('../../../../portal-site/rewards.html', import.meta.url), 'utf8');
const CLAIMED = { dealId: 3, code: 'GLOW15', title: '15% off skincare', brand: { name: 'GlowLab', website: 'https://glow.example' }, validTill: '2027-01-01' };
const OFFER = { dealId: 4, title: 'Free tote', description: 'd', brand: { id: 2, name: 'Alpha', website: 'https://alpha.example' } };

async function open(search, routes) {
  const calls = [];
  const dom = new JSDOM(HTML.replace(/<script>/, '<script>window.__ready=1;'), {
    url: `https://www.shoperks.in/rewards.html${search}`, runScripts: 'dangerously', pretendToBeVisual: true,
    beforeParse(w) {
      w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
      w.HTMLDialogElement.prototype.close = function () { this.open = false; };
      w.fetch = async (url, init = {}) => {
        const path = new URL(url).pathname.replace(/.*\/api/, '');
        const body = init.body ? JSON.parse(init.body) : null;
        calls.push({ path, body });
        const [status, json] = (routes[path] ?? (() => [201, { ok: true }]))(body);
        return { ok: status < 400, status, json: async () => json };
      };
    },
  });
  await new Promise((r) => setTimeout(r, 50));
  return { dom, doc: dom.window.document, calls };
}

test('order already claimed: shows the same coupon instead of the offer list', async () => {
  const { doc } = await open('?pid=abc', { '/offers': () => [200, { offers: [OFFER], pid: 'abc', claimed: CLAIMED }] });
  const card = doc.getElementById('claimed');
  assert.ok(card, 'claimed card rendered');
  assert.match(card.textContent, /GLOW15/);
  assert.match(card.textContent, /GlowLab/);
  assert.equal(card.querySelector('a').getAttribute('href'), 'https://glow.example');
  assert.match(doc.querySelector('.hero').textContent, /already claimed/);
  assert.doesNotMatch(doc.getElementById('grid').textContent, /Free tote/);
  assert.doesNotMatch(card.outerHTML + doc.querySelector('.hero').outerHTML, /\u2014/);
});

test('claim answered 409 already_claimed: dialog closes and the existing coupon is shown', async () => {
  const { doc } = await open('?pid=abc', {
    '/offers': () => [200, { offers: [OFFER], pid: 'abc' }],
    '/claim': () => [409, { error: 'already_claimed', claimed: CLAIMED }],
  });
  doc.querySelector('#grid button').click();
  doc.getElementById('em').value = 'a@b.co';
  doc.getElementById('cs').click(); // U2: the button stays disabled until the box is ticked
  doc.getElementById('go').click();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(doc.getElementById('dlg').open, false);
  assert.match(doc.getElementById('claimed').textContent, /GLOW15/);
});

test('ingest from link params: no invented amount or currency, no discount code', async () => {
  const { calls } = await open('?shop=h.myshopify.com&order=123', {
    '/ingest': () => [201, { pid: 'p1' }],
    '/offers': () => [200, { offers: [], pid: 'p1', reason: 'no_eligible' }],
  });
  const ing = calls.find((c) => c.path === '/ingest').body;
  assert.equal(ing.amount, null);
  assert.equal(ing.currency, null);
  assert.equal('couponCode' in ing, false);
  assert.ok(calls.some((c) => c.path === '/offers'));
});

// Review M5: /offers no longer sends the code. The portal asks for the claim email and reveals it.
const CLAIMED_NO_CODE = { dealId: 3, title: '15% off skincare', brand: { name: 'GlowLab', website: 'https://glow.example' }, validTill: '2027-01-01' };

test('already claimed without a code: asks for the claim email, then reveals the coupon', async () => {
  const { doc, calls } = await open('?pid=abc', {
    '/offers': () => [200, { offers: [OFFER], pid: 'abc', claimed: CLAIMED_NO_CODE }],
    '/claim': (b) => (b.email === 'buyer@x.io' ? [200, { ...CLAIMED_NO_CODE, code: 'GLOW15' }] : [404, { error: 'no_matching_claim' }]),
  });
  assert.match(doc.querySelector('.hero').textContent, /Enter the email you used/);
  assert.doesNotMatch(doc.getElementById('claimed').textContent, /GLOW15/);
  const form = doc.getElementById('reveal');
  doc.getElementById('rem').value = 'wrong@x.io';
  form.dispatchEvent(new doc.defaultView.Event('submit', { cancelable: true }));
  await new Promise((r) => setTimeout(r, 30));
  assert.match(doc.getElementById('rer').textContent, /does not match/);
  const sent = calls.filter((c) => c.path === '/claim').at(-1).body;
  assert.deepEqual(sent, { pid: 'abc', email: 'wrong@x.io', reveal: true }, 'reveal sends no consent, deal or name');
  doc.getElementById('rem').value = 'buyer@x.io';
  doc.getElementById('reveal').dispatchEvent(new doc.defaultView.Event('submit', { cancelable: true }));
  await new Promise((r) => setTimeout(r, 30));
  assert.match(doc.getElementById('claimed').textContent, /GLOW15/);
  assert.equal(doc.getElementById('reveal'), null, 'form gone once the code is shown');
});

test('claim answered 409 already_have: shows the existing coupon with the earlier-order message', async () => {
  const { doc } = await open('?pid=abc', {
    '/offers': () => [200, { offers: [OFFER], pid: 'abc' }],
    '/claim': () => [409, { error: 'already_have', claimed: CLAIMED }],
  });
  doc.querySelector('#grid button').click();
  doc.getElementById('em').value = 'a@b.co';
  doc.getElementById('cs').click(); // U2: the button stays disabled until the box is ticked
  doc.getElementById('go').click();
  await new Promise((r) => setTimeout(r, 30));
  assert.match(doc.querySelector('.hero').textContent, /earlier order/);
  assert.match(doc.getElementById('claimed').textContent, /GLOW15/);
});

for (const [error, words] of [['already_used', /already used this coupon/], ['already_expired', /has run out/]]) {
  test(`claim answered 409 ${error}: says so, shows no code, and the buyer can pick another offer`, async () => {
    const { doc } = await open('?pid=abc', {
      '/offers': () => [200, { offers: [OFFER], pid: 'abc' }],
      '/claim': () => [409, { error, claimed: { ...CLAIMED, code: null } }],
    });
    doc.querySelector('#grid button').click();
    doc.getElementById('em').value = 'a@b.co';
    doc.getElementById('cs').click();
    doc.getElementById('go').click();
    await new Promise((r) => setTimeout(r, 30));
    assert.match(doc.getElementById('er').textContent, words);
    assert.match(doc.getElementById('er').textContent, /pick another offer/);
    assert.equal(doc.getElementById('claimed'), null, 'offer list stays');
    assert.doesNotMatch(doc.body.textContent.replace(HTML, ''), /GLOW15/);
  });

  test(`show my coupon answered 409 ${error}: a clear message, no code, no form`, async () => {
    const { doc } = await open('?pid=abc', {
      '/offers': () => [200, { offers: [], pid: 'abc', claimed: { ...CLAIMED, code: null } }],
      '/claim': () => [409, { error, claimed: { ...CLAIMED, code: null } }],
    });
    doc.getElementById('rem').value = 'a@b.co';
    doc.getElementById('reveal').dispatchEvent(new doc.defaultView.Event('submit', { cancelable: true }));
    await new Promise((r) => setTimeout(r, 30));
    assert.match(doc.querySelector('.hero').textContent, words);
    assert.equal(doc.getElementById('reveal'), null);
  });
}

test('claim answered 429: a plain "wait and try again" message', async () => {
  const { doc } = await open('?pid=abc', {
    '/offers': () => [200, { offers: [OFFER], pid: 'abc' }],
    '/claim': () => [429, { error: 'rate_limited' }],
  });
  doc.querySelector('#grid button').click();
  doc.getElementById('em').value = 'a@b.co';
  doc.getElementById('cs').click(); // U2: the button stays disabled until the box is ticked
  doc.getElementById('go').click();
  await new Promise((r) => setTimeout(r, 30));
  assert.match(doc.getElementById('er').textContent, /Too many tries/);
});

test('buyer-facing copy has no em dashes (review L8)', () => {
  assert.doesNotMatch(HTML, /\u2014/);
});
