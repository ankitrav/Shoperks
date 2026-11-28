// WP18: headless Chrome check of the buyer portal pages (portal-site/rewards.html v2, portal-site/unsubscribe.html)
// at 1280 px and 390 px. Every request is answered by Playwright route handlers (pages from portal-site/, API
// answers from fixtures below), so nothing reaches shoperks.in or Supabase. Checks per screen: no console errors,
// no page errors, no horizontal scroll, no em dash in the visible text, every input labelled, every button named.
// Screenshots: docs/v2/ui/screenshots/u2-portal/ (or $CHECK_SHOTS_DIR/u2-portal when test-all.sh runs it).
// Env: PLAYWRIGHT_PATH, CHROME_PATH. Prints "ok <screen>" / "FAIL <screen>: why"; exits 1 on any failure.
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const here = dirname(fileURLToPath(import.meta.url));
const PORTAL = join(here, '..', 'portal-site');
const shots = process.env.CHECK_SHOTS_DIR ? join(process.env.CHECK_SHOTS_DIR, 'u2-portal') : join(here, '..', 'docs/v2/ui/screenshots/u2-portal');
mkdirSync(shots, { recursive: true });

const API = 'https://uaokecumrzewyrtxzxov.supabase.co/functions/v1/api';
const SITE = 'https://www.shoperks.in';
const EM_DASH = String.fromCharCode(0x2014);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const DAY = 86400e3;
const iso = (d) => new Date(Date.now() + d * DAY + 3600e3).toISOString();

const OFFERS = [
  { dealId: 11, mode: 'coupon', title: '15% off your first order', description: 'Clean, gentle skincare made in India.', validityDays: 21,
    expiresAt: iso(26), discount: { type: 'percentage', value: 15, minSubtotal: 999, currency: 'INR' },
    brand: { id: 5, name: 'GlowLab', website: 'https://glowlab.example.com' } },
  { dealId: 12, mode: 'coupon', title: 'Flat ₹300 off sneakers', description: 'Everyday sneakers, free returns.', validityDays: 28,
    expiresAt: iso(30), discount: { type: 'fixed_amount', value: 300, minSubtotal: 1999, currency: 'INR' },
    brand: { id: 6, name: 'StrideCo', website: 'https://stride.example.com' } },
  { dealId: 13, mode: 'link', title: 'hidden', description: 'hidden', shopUrl: 'https://tote.example.com/?sp=0123456789abcdef',
    brand: { id: 7, name: 'ToteHouse', tagline: 'Canvas bags that last for years.', website: 'https://tote.example.com' } },
];
const CODE = 'GLOW-7Q2XK9';
const CLAIM_AUTO = { code: CODE, title: OFFERS[0].title, brand: { name: 'GlowLab', website: 'https://glowlab.example.com' },
  validTill: iso(60), expiresAt: iso(24), linkMode: 'auto',
  shopUrl: `https://glowlab.example.com/discount/${CODE}?redirect=%2F%3Fsp%3D0123456789abcdef` };
const CLAIM_COPY = { ...CLAIM_AUTO, linkMode: 'copy', shopUrl: 'https://glowlab.example.com/?sp=0123456789abcdef' };

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function openClaim(page, { reminder = false, submit = true } = {}) {
  await page.click('#grid button[data-i]');
  await page.fill('#em', 'buyer@example.com');
  await page.check('#cs');
  if (reminder) await page.check('#rm');
  if (submit) await page.click('#go');
}

const SCREENS = [
  { name: 'u2-01-offers', url: '/rewards.html?pid=abc', api: { offers: [200, { offers: OFFERS, pid: 'abc' }] },
    ready: (p) => p.waitForSelector('.link-card') },
  { name: 'u2-02-claim-form', url: '/rewards.html?pid=abc', api: { offers: [200, { offers: OFFERS, pid: 'abc' }] },
    ready: async (p) => { await p.waitForSelector('#grid button[data-i]'); await p.click('#grid button[data-i]'); await p.fill('#em', 'buyer@example.com'); } },
  { name: 'u2-03-confirming-order', url: '/rewards.html?pid=abc',
    api: { offers: [200, { offers: OFFERS, pid: 'abc' }], claim: [409, { error: 'order_unverified', retryAfter: 30 }] },
    ready: async (p) => { await p.waitForSelector('#grid button[data-i]'); await openClaim(p, { reminder: true }); await p.waitForSelector('#wait:not([hidden])'); } },
  { name: 'u2-04-not-confirmed', url: '/rewards.html?pid=abc',
    api: { offers: [200, { offers: OFFERS, pid: 'abc' }], claim: [409, { error: 'order_unverified', retryAfter: 0 }] },
    ready: async (p) => { await p.waitForSelector('#grid button[data-i]'); await openClaim(p); await p.waitForFunction(() => /could not confirm/.test(document.getElementById('er').textContent)); } },
  { name: 'u2-05-coupon-auto-apply', url: '/rewards.html?pid=abc',
    api: { offers: [200, { offers: OFFERS, pid: 'abc' }], claim: [200, CLAIM_AUTO] },
    ready: async (p) => { await p.waitForSelector('#grid button[data-i]'); await openClaim(p); await p.waitForSelector('a.shop'); } },
  { name: 'u2-06-coupon-copy-code', url: '/rewards.html?pid=abc',
    api: { offers: [200, { offers: OFFERS, pid: 'abc' }], claim: [200, CLAIM_COPY] },
    ready: async (p) => { await p.waitForSelector('#grid button[data-i]'); await openClaim(p); await p.waitForSelector('#cp'); await p.click('#cp'); await p.waitForFunction(() => document.getElementById('cp').textContent === 'Copied'); } },
  { name: 'u2-07-already-claimed', url: '/rewards.html?pid=abc',
    api: { offers: [200, { offers: OFFERS, pid: 'abc', claimed: { dealId: 11, title: OFFERS[0].title, brand: CLAIM_AUTO.brand, validTill: iso(60) } }] },
    ready: (p) => p.waitForSelector('#reveal') },
  { name: 'u2-08-unsubscribe', url: '/unsubscribe.html?t=abc.def', api: {}, ready: (p) => p.waitForSelector('#go') },
  { name: 'u2-09-unsubscribe-done', url: '/unsubscribe.html?t=abc.def', api: { unsubscribe: [200, 'ok'] },
    ready: async (p) => { await p.click('#go'); await p.waitForSelector('#done:not([hidden])'); } },
];

const VIEWPORTS = [{ tag: 'desktop', width: 1280, height: 900 }, { tag: 'mobile', width: 390, height: 844 }];
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'] });
let failed = 0;
let count = 0;

for (const vp of VIEWPORTS) {
  for (const s of SCREENS) {
    const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1, locale: 'en-IN',
      timezoneId: 'Asia/Kolkata' });
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: SITE });
    const unexpected = [];
    await ctx.route('**/*', async (route) => {
      const u = new URL(route.request().url());
      if (u.origin === SITE) {
        if (/\.(png|ico)$/.test(u.pathname)) return route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
        const file = u.pathname.replace(/^\//, '');
        if (/^[a-z-]+\.html$/.test(file)) return route.fulfill({ status: 200, contentType: 'text/html', body: readFileSync(join(PORTAL, file)) });
        return route.fulfill({ status: 404, body: 'not here' });
      }
      if (u.href.startsWith(API)) {
        const key = u.pathname.replace(/.*\/api\//, '');
        const ans = s.api[key];
        if (ans) {
          const [status, body] = ans;
          return route.fulfill({ status, contentType: typeof body === 'string' ? 'text/plain' : 'application/json',
            body: typeof body === 'string' ? body : JSON.stringify(body) });
        }
        return route.fulfill({ status: 201, contentType: 'application/json', body: '{"ok":true}' }); // track, ingest
      }
      unexpected.push(u.href);
      return route.abort();
    });
    const page = await ctx.newPage();
    const errors = [];
    // Chrome logs every 4xx answer as a console error. A 409 from /claim is an expected API answer the page handles
    // (order_unverified), so only that exact network line is ignored; any script error still fails the screen.
    const expected409 = /^Failed to load resource: the server responded with a status of 409/;
    page.on('console', (m) => m.type() === 'error' && !(expected409.test(m.text()) && s.api.claim?.[0] === 409) && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(String(e)));
    let problem = '';
    try {
      await page.goto(SITE + s.url, { waitUntil: 'load' });
      await s.ready(page);
      await wait(250);
    } catch (e) {
      problem = 'not ready: ' + String(e).split('\n')[0];
    }
    const m = await page.evaluate(() => {
      const named = (el) => (el.getAttribute('aria-label') || el.textContent || '').trim().length > 0;
      return {
        hscroll: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        text: document.body.innerText,
        unnamed: [...document.querySelectorAll('button:not([hidden]), a[href]')].filter((el) => !named(el)).map((el) => el.outerHTML.slice(0, 80)),
        unlabelled: [...document.querySelectorAll('input')].filter((el) => !(el.labels && el.labels.length) && !el.getAttribute('aria-label')).map((el) => el.outerHTML.slice(0, 80)),
      };
    });
    const name = `${s.name}-${vp.tag}`;
    await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
    const why = [
      problem,
      errors.length ? `console errors: ${errors.join(' | ')}` : '',
      m.hscroll ? 'horizontal scroll' : '',
      m.text.includes(EM_DASH) ? 'em dash in visible text' : '',
      m.unnamed.length ? `unnamed controls: ${m.unnamed.join(', ')}` : '',
      m.unlabelled.length ? `unlabelled inputs: ${m.unlabelled.join(', ')}` : '',
      unexpected.length ? `unexpected requests: ${unexpected.join(', ')}` : '',
    ].filter(Boolean);
    count++;
    if (why.length) { failed++; console.log(`FAIL ${name}: ${why.join('; ')}`); } else console.log(`ok ${name}`);
    await ctx.close();
  }
}
await browser.close();
console.log(`portal check: ${count - failed}/${count} screens ok, screenshots in ${shots}`);
process.exit(failed ? 1 : 0);
