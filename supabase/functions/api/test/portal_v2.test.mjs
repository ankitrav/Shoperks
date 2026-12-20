// WP18: portal-site/rewards.html v2 and portal-site/unsubscribe.html (jsdom, fetch stubbed, no network).
// Offer cards with discount and expiry, link-arm card, two consent boxes (versions sent, reminder unticked),
// "Confirming your order" retries (stop after 5), copy button, auto-apply vs plain link, shop_click tracking.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { hashText } from '../../../../scripts/consent-hash.mjs';

const HTML = readFileSync(new URL('../../../../portal-site/rewards.html', import.meta.url), 'utf8');
// Reminders on: the same page with the launch switch flipped (ROLLOUT_U2 section 11, expiry_reminders step).
const HTML_REM = HTML.replace('const REMINDERS_ON = false;', 'const REMINDERS_ON = true;');
const UNSUB = readFileSync(new URL('../../../../portal-site/unsubscribe.html', import.meta.url), 'utf8');
const LOCK = JSON.parse(readFileSync(new URL('../../../../docs/v2/compliance/legal-docs.lock.json', import.meta.url), 'utf8'));
const EM_DASH = String.fromCharCode(0x2014);
const DAY = 86400e3;
const iso = (days) => new Date(Date.now() + days * DAY + 3600e3).toISOString();

const COUPON = {
  dealId: 11, mode: 'coupon', title: '15% off skincare', description: 'Clean skincare for every day.', validityDays: 21,
  expiresAt: iso(26), discount: { type: 'percentage', value: 15, minSubtotal: 999, currency: 'INR' },
  brand: { id: 5, name: 'GlowLab', website: 'https://glow.example.com' },
};
const LINK = {
  dealId: 12, mode: 'link', title: 'INR 200 off', description: 'Hidden in link arm', shopUrl: 'https://tote.example.com/?sp=0123456789abcdef',
  brand: { id: 6, name: 'ToteCo', tagline: 'Bags for every day', website: 'https://tote.example.com' },
};
const CODE = 'SPK-GL-7Q2X';
const AUTO = {
  code: CODE, title: COUPON.title, brand: { name: 'GlowLab', website: 'https://glow.example.com' }, validTill: iso(60), expiresAt: iso(17),
  linkMode: 'auto', shopUrl: `https://glow.example.com/discount/${CODE}?redirect=%2F%3Fsp%3D0123456789abcdef`,
};

async function open(routes, { search = '?pid=abc', html = HTML, clipboard = true } = {}) {
  const calls = [];
  const errors = [];
  const dom = new JSDOM(html, {
    url: `https://www.shoperks.in/x.html${search}`, runScripts: 'dangerously', pretendToBeVisual: true,
    beforeParse(w) {
      w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
      w.HTMLDialogElement.prototype.close = function () { this.open = false; };
      w.console.error = (...a) => errors.push(a.join(' '));
      if (clipboard) Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async (t) => { w.__copied = t; } } });
      w.fetch = async (url, init = {}) => {
        const u = new URL(url);
        const path = u.pathname.replace(/.*\/api/, '');
        const body = init.body ? JSON.parse(init.body) : null;
        calls.push({ path, body, search: u.search, init });
        const [status, json] = (routes[path] ?? (() => [201, { ok: true }]))(body, calls);
        return { ok: status < 400, status, json: async () => json, text: async () => String(json) };
      };
    },
  });
  await tick(50);
  return { dom, doc: dom.window.document, win: dom.window, calls, errors };
}
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const offersRoute = (offers = [COUPON, LINK]) => ({ '/offers': () => [200, { offers, pid: 'abc' }] });

async function fillClaim(doc, { reminder = false } = {}) {
  doc.querySelector('#grid button[data-i]').click();
  doc.getElementById('em').value = 'buyer@example.com';
  doc.getElementById('cs').click();
  if (reminder) doc.getElementById('rm').click();
  doc.getElementById('go').click();
  await tick(30);
}

test('consent texts on the page are the exact canonical words of the lock file (hash match), versions match', () => {
  const grab = (name) => {
    const m = new RegExp(`const ${name} = \\{\\s*version: "([^"]+)",\\s*text: "([^"]+)"`).exec(HTML);
    assert.ok(m, name);
    return { version: m[1], text: m[2] };
  };
  for (const [name, doc] of [['CONSENT', 'buyer_claim_consent'], ['REMINDER', 'buyer_reminder_consent']]) {
    const c = grab(name);
    const lock = LOCK.docs.find((d) => d.doc === doc);
    assert.equal(c.version, lock.version, `${name} version`);
    assert.equal(hashText(c.text), lock.sha256, `${name} text hash`);
  }
});

test('offer card shows the discount, minimum spend and the validity rule; link-arm card has no claim button', async () => {
  const { doc, errors } = await open(offersRoute());
  const cards = doc.querySelectorAll('#grid .card');
  assert.equal(cards.length, 2);
  const c = cards[0].textContent;
  assert.match(c, /15% off on orders over ₹999/);
  assert.match(c, /At least 21 days to use it after you claim/);
  const link = cards[1];
  assert.match(link.textContent, /Discover ToteCo/);
  assert.match(link.textContent, /Bags for every day/);
  assert.doesNotMatch(link.textContent, /INR 200 off|Hidden in link arm/, 'no coupon promise in the link arm');
  assert.equal(link.querySelector('button'), null);
  const a = link.querySelector('a');
  assert.equal(a.getAttribute('href'), LINK.shopUrl);
  assert.equal(a.textContent, 'Visit ToteCo');
  assert.deepEqual(errors, []);
});

test('link-arm "Visit" sends shop_click with mode link', async () => {
  const { doc, calls } = await open(offersRoute());
  doc.querySelector('#grid a[data-visit]').click();
  await tick();
  const t = calls.find((x) => x.path === '/track' && x.body.event === 'shop_click');
  assert.deepEqual(t.body, { event: 'shop_click', pid: 'abc', dealId: 12, brandId: 6, metadata: { mode: 'link' } });
});

test('launch default: no reminder box, no name field, claim sends reminder false and no reminderVersion', async () => {
  assert.notEqual(HTML_REM, HTML, 'REMINDERS_ON switch present');
  const s = await open({ ...offersRoute(), '/claim': () => [200, AUTO] });
  s.doc.querySelector('#grid button[data-i]').click();
  assert.equal(s.doc.getElementById('rm'), null, 'no reminder box while reminders are off');
  assert.equal(s.doc.getElementById('nm'), null, 'no name field (D2: email only)');
  s.doc.querySelector('#x').click();
  await fillClaim(s.doc);
  const b = s.calls.find((x) => x.path === '/claim').body;
  assert.equal(b.reminder, false);
  assert.equal('reminderVersion' in b, false);
  assert.equal('name' in b, false);
});

test('claim form (reminders on): two separate boxes, both unticked, button disabled until the first is ticked; reminder alone does nothing', async () => {
  const { doc } = await open(offersRoute(), { html: HTML_REM });
  doc.querySelector('#grid button[data-i]').click();
  const cs = doc.getElementById('cs'), rm = doc.getElementById('rm'), go = doc.getElementById('go');
  assert.equal(cs.checked, false);
  assert.equal(rm.checked, false, 'reminder box unticked by default');
  assert.equal(go.disabled, true);
  rm.click();
  assert.equal(go.disabled, true, 'reminder alone does not enable the claim');
  cs.click();
  assert.equal(go.disabled, false);
  assert.match(doc.getElementById('csText').textContent, /^I agree that Shoperks may use my email/);
  assert.equal(doc.querySelector('#csText a').getAttribute('href'), 'https://www.shoperks.in/rewards-privacy.html');
  assert.equal(doc.getElementById('rmText').textContent, 'Email me one reminder from Shoperks before this coupon expires. One email only. I can unsubscribe at any time.');
});

test('claim (reminders on) sends consentVersion always and reminderVersion only when the reminder box is ticked', async () => {
  let s = await open({ ...offersRoute(), '/claim': () => [200, AUTO] }, { html: HTML_REM });
  await fillClaim(s.doc);
  let b = s.calls.find((x) => x.path === '/claim').body;
  assert.equal(b.consentVersion, '2026-12-01');
  assert.equal(b.reminder, false);
  assert.equal('reminderVersion' in b, false);
  s = await open({ ...offersRoute(), '/claim': () => [200, AUTO] }, { html: HTML_REM });
  await fillClaim(s.doc, { reminder: true });
  b = s.calls.find((x) => x.path === '/claim').body;
  assert.deepEqual([b.consent, b.consentVersion, b.reminder, b.reminderVersion, b.dealId], [true, '2026-12-01', true, '2026-12-01', 11]);
});

test('coupon revealed (auto mode): code, copy button, use-by date with days left, Shop now link, shop_click auto', async () => {
  const { doc, win, calls } = await open({ ...offersRoute(), '/claim': () => [200, AUTO] });
  await fillClaim(doc);
  const dlg = doc.getElementById('dlgBody');
  assert.match(dlg.querySelector('.code').textContent, new RegExp(CODE));
  assert.match(dlg.querySelector('.use-by').textContent, /^Use by .+ 2026|^Use by .+ 2027/);
  assert.match(dlg.querySelector('.use-by').textContent, /\(17 days left\)$/);
  const a = dlg.querySelector('a.shop');
  assert.equal(a.getAttribute('href'), AUTO.shopUrl);
  assert.match(a.textContent, /^Shop now at GlowLab/);
  assert.match(dlg.textContent, /Your code is added for you at checkout/);
  doc.getElementById('cp').click();
  await tick();
  assert.equal(win.__copied, CODE);
  assert.equal(doc.getElementById('cp').textContent, 'Copied');
  a.click();
  await tick();
  const t = calls.find((x) => x.path === '/track' && x.body.event === 'shop_click');
  assert.deepEqual(t.body.metadata, { mode: 'auto' });
  assert.equal(t.body.dealId, 11);
  assert.equal(t.init.keepalive, true, 'sent even while the tab navigates');
});

test('probe says no auto-apply (copy mode): plain link plus "paste this code"; copy still works without the clipboard API', async () => {
  const COPY = { ...AUTO, linkMode: 'copy', shopUrl: 'https://glow.example.com/?sp=0123456789abcdef' };
  const { doc, win } = await open({ ...offersRoute(), '/claim': () => [200, COPY] }, { clipboard: false });
  win.document.execCommand = () => true;
  await fillClaim(doc);
  const a = doc.querySelector('#dlgBody a.shop');
  assert.equal(a.getAttribute('href'), COPY.shopUrl);
  assert.equal(a.dataset.mode, 'copy');
  assert.match(a.textContent, /^Shop at GlowLab/);
  assert.match(doc.getElementById('dlgBody').textContent, /Paste this code at checkout/);
  doc.getElementById('cp').click();
  await tick();
  assert.equal(doc.getElementById('cp').textContent, 'Copied');
});

test('unsafe or missing shop link falls back to the https brand website; never a javascript: link', async () => {
  const BAD = { ...AUTO, linkMode: 'auto', shopUrl: 'javascript:alert(1)' };
  const { doc } = await open({ ...offersRoute(), '/claim': () => [200, BAD] });
  await fillClaim(doc);
  const a = doc.querySelector('#dlgBody a.shop');
  assert.equal(a.getAttribute('href'), 'https://glow.example.com');
  assert.equal(a.dataset.mode, 'copy');
  assert.match(doc.getElementById('dlgBody').textContent, /Paste this code at checkout/);
});

test('unverified order: "Confirming your order" while retrying, then the coupon', async () => {
  let n = 0;
  const { doc, calls } = await open({
    ...offersRoute(),
    '/claim': () => (++n < 3 ? [409, { error: 'order_unverified', retryAfter: 0.05 }] : [200, AUTO]),
  });
  doc.querySelector('#grid button[data-i]').click();
  doc.getElementById('em').value = 'buyer@example.com';
  doc.getElementById('cs').click();
  doc.getElementById('go').click();
  await tick(20);
  const wait = doc.getElementById('wait');
  assert.equal(wait.hidden, false);
  assert.match(wait.textContent, /Confirming your order with the store/);
  await tick(200);
  assert.equal(calls.filter((x) => x.path === '/claim').length, 3);
  assert.match(doc.getElementById('dlgBody').textContent, new RegExp(CODE));
});

test('unverified order: stops after 5 retries with "try again in a minute"; Try again starts over', async () => {
  const { doc, calls } = await open({ ...offersRoute(), '/claim': () => [409, { error: 'order_unverified', retryAfter: 0 }] });
  await fillClaim(doc);
  await tick(100);
  assert.equal(calls.filter((x) => x.path === '/claim').length, 6, 'first try + 5 retries');
  assert.equal(doc.getElementById('wait').hidden, true);
  assert.equal(doc.getElementById('er').textContent, 'We could not confirm this order yet. Try again in a minute.');
  const go = doc.getElementById('go');
  assert.equal(go.textContent, 'Try again');
  assert.equal(go.disabled, false);
  go.click();
  await tick(100);
  assert.equal(calls.filter((x) => x.path === '/claim').length, 12);
});

test('stale page (consent_version_unknown) asks to reload', async () => {
  const { doc } = await open({ ...offersRoute(), '/claim': () => [400, { error: 'consent_version_unknown' }] });
  await fillClaim(doc);
  assert.match(doc.getElementById('er').textContent, /out of date/);
});

test('already claimed with the v2 answer: code, use-by date and the shop link on the claimed card', async () => {
  const { doc } = await open({ ...offersRoute(), '/claim': () => [409, { error: 'already_have', claimed: AUTO }] });
  await fillClaim(doc);
  const card = doc.getElementById('claimed');
  assert.match(card.textContent, new RegExp(CODE));
  assert.match(card.textContent, /Use by .+\(17 days left\)/);
  assert.equal(card.querySelector('a.shop').getAttribute('href'), AUTO.shopUrl);
  assert.match(doc.querySelector('.hero').textContent, /earlier order/);
});

test('mobile and older API answers: no expiresAt or discount still renders cleanly', async () => {
  const OLD = { dealId: 4, title: 'Free tote', description: 'd', validTill: iso(30), brand: { id: 2, name: 'Alpha', website: 'https://alpha.example' } };
  const { doc, errors } = await open({ '/offers': () => [200, { offers: [OLD], pid: 'abc' }] });
  const card = doc.querySelector('#grid .card');
  assert.match(card.textContent, /Use by /);
  assert.equal(card.querySelector('.disc'), null);
  assert.deepEqual(errors, []);
});

test('unsubscribe page: posts the token once, shows the same Done text for any outcome', async () => {
  for (const [search, status] of [['?t=abc.def', 200], ['?t=bad', 200], ['', 200]]) {
    const { doc, calls } = await open({ '/unsubscribe': () => [status, 'ok'] }, { html: UNSUB, search });
    assert.equal(doc.querySelector('h2').textContent, 'Stop reminder emails');
    doc.getElementById('go').click();
    await tick(30);
    const posts = calls.filter((x) => x.path === '/unsubscribe');
    if (search) {
      assert.equal(posts.length, 1);
      assert.equal(posts[0].init.method, 'POST');
      assert.equal(new URLSearchParams(posts[0].search).get('t'), search.slice(3));
    } else assert.equal(posts.length, 0);
    assert.equal(doc.getElementById('done').textContent,
      'Done. Shoperks will not email this address again. You can still use any coupon you already have.');
    assert.equal(doc.getElementById('go').hidden, true);
  }
  // network failure: same words
  const { doc } = await open({ '/unsubscribe': () => { throw new Error('offline'); } }, { html: UNSUB, search: '?t=x' });
  doc.getElementById('go').click();
  await tick(30);
  assert.match(doc.getElementById('done').textContent, /^Done\./);
});

test('no em dash (U+2014) anywhere in either page; staging build can rewrite the API URL', () => {
  for (const page of [HTML, UNSUB]) {
    assert.ok(!page.includes(EM_DASH));
    assert.match(page, /const API = "https:\/\/uaokecumrzewyrtxzxov\.supabase\.co\/functions\/v1\/api";/);
  }
});

// Found on staging 2026-12-20: `.wait{display:flex}` beat the `hidden` attribute, so "Confirming your order with
// the store..." spun from the moment the claim form opened. A global [hidden] rule must win over any class.
test('hidden elements stay hidden: [hidden] rule with !important, claim form opens without the waiting spinner',  () => {
  assert.match(HTML, /\[hidden\]\{display:none!important\}/, 'global [hidden] rule present');
  for (const page of [HTML, UNSUB]) {
    const css = (page.match(/<style>([\s\S]*?)<\/style>/) || [])[1] || '';
    const hiddenClasses = [...page.matchAll(/class="([a-z-]+)"[^>]*\shidden[\s>]/g)].map((m) => m[1]);
    for (const c of hiddenClasses) {
      const rule = new RegExp('(^|[}\\s,])\\.' + c + '\\{[^}]*display:(?!none)', 'm');
      if (rule.test(css)) assert.match(page, /\[hidden\]\{display:none!important\}/, `.${c} sets display but [hidden] rule missing`);
    }
  }
});
