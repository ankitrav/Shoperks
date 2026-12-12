// Headless check of every screen in mock mode at 1280px and 390px.
// Fails on console errors, page errors, horizontal scroll, unnamed controls, storage use or CLS >= 0.1.
// Usage: node build.mjs --mock && node check.mjs   (needs Playwright + Chrome/Chromium)
// Env: PLAYWRIGHT_PATH (module path), CHROME_PATH (browser binary), CHECK_SHOTS_DIR (default ../docs/v2/ui/screenshots/)
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const PORT = Number(process.env.CHECK_PORT || 4173); // CHECK_PORT: run next to other checks without a clash
const BASE = `http://127.0.0.1:${PORT}`;
const shots = process.env.CHECK_SHOTS_DIR || join(here, '../docs/v2/ui/screenshots'); // test-all.sh points this at a temp dir
mkdirSync(join(shots, 'u2'), { recursive: true }); // u2/: Update 2 screens (WP8)

const server = spawn(process.execPath, [join(here, 'serve.mjs'), 'dist-mock'], { env: { ...process.env, PORT: String(PORT) }, stdio: 'pipe' });
await new Promise((r) => server.stdout.once('data', r));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const text = (page, t) => page.getByText(t, { exact: false }).first().waitFor({ timeout: 20000 });

const SCREENS = [
  { name: '01-onb-category', url: '/app/onboarding?mock=new', ready: (p) => text(p, 'Clothing') },
  { name: '02-onb-category-picked', url: '/app/onboarding?mock=new', ready: async (p) => { await text(p, 'Clothing'); await p.getByRole('button', { name: /Clothing/ }).click(); await p.getByRole('button', { name: /Shoes/ }).click(); } },
  { name: '03-onb-banner-waiting', url: '/app/onboarding?mock=waiting', ready: (p) => text(p, 'Waiting for you to add it') },
  {
    name: '04-onb-banner-live',
    url: '/app/onboarding?mock=waiting',
    ready: async (p, ctx) => {
      await text(p, 'Waiting for you to add it');
      const popup = ctx.waitForEvent('page');
      await p.getByRole('link', { name: /Open the editor/ }).click();
      (await popup).close();
      await text(p, 'We can see your banner');
    },
  },
  {
    name: '05-onb-done',
    url: '/app/onboarding?mock=waiting',
    ready: async (p, ctx) => {
      await text(p, 'Waiting for you to add it');
      const popup = ctx.waitForEvent('page');
      await p.getByRole('link', { name: /Open the editor/ }).click();
      (await popup).close();
      await text(p, 'We can see your banner');
      await p.getByRole('button', { name: 'Continue' }).click();
      await text(p, "You're all set");
    },
  },
  { name: '10-home', url: '/app/?mock=default', ready: (p) => text(p, 'Top partner offers').then(() => text(p, 'claims')) },
  { name: '11-home-loading', url: '/app/?mock=slow', ready: () => wait(600) },
  { name: '12-home-setup', url: '/app/?mock=waiting', ready: (p) => text(p, 'Finish setup (1 step left)') },
  { name: '13-home-empty', url: '/app/?mock=empty', ready: (p) => text(p, 'Your numbers will show here') },
  { name: '14-home-error', url: '/app/?mock=error', ready: (p) => text(p, "We couldn't load your numbers") },
  { name: '15-home-off', url: '/app/?mock=off', ready: (p) => text(p, 'Partner offers are off') },
  { name: '16-app-down', url: '/app/?mock=down', ready: (p) => text(p, "We couldn't load Shoperks") },
  { name: '20-offers', url: '/app/offers?mock=default', ready: (p) => text(p, 'Blue Pine Socks') },
  {
    name: '21-offers-unsaved',
    url: '/app/offers?mock=default',
    ready: async (p) => {
      await text(p, 'Blue Pine Socks');
      await p.getByRole('switch', { name: /Allow them anyway/ }).click();
      await text(p, 'Unsaved changes');
    },
  },
  {
    name: '22-offers-save-error',
    url: '/app/offers?mock=fail-save',
    ready: async (p) => {
      await text(p, 'Blue Pine Socks');
      await p.getByRole('switch', { name: /Let me OK new shops first/ }).click();
      await p.getByRole('button', { name: 'Save', exact: true }).click();
      await text(p, "We couldn't save your changes");
    },
  },
  {
    name: '23-offers-blocked-toast',
    url: '/app/offers?mock=default',
    ready: async (p) => {
      await text(p, 'Peak Sip Coffee');
      await p.getByRole('button', { name: 'Block Peak Sip Coffee' }).click();
      await text(p, 'Peak Sip Coffee blocked');
    },
  },
  { name: '30-settings', url: '/app/settings?mock=default', ready: (p) => text(p, 'Publish my offers on other shops') },
  { name: '40-privacy', url: '/app/privacy?mock=default', ready: (p) => text(p, 'The short version') },
  { name: '41-help', url: '/app/help?mock=default', ready: (p) => text(p, 'Common questions') },
  // ---- Update 2, WP8: Publish offers (screenshots in u2/)
  { name: 'u2/50-myoffers-off', url: '/app/my-offers?mock=default', ready: (p) => text(p, 'I accept the Shoperks Advertiser Terms') },
  {
    name: 'u2/51-turnon-terms-required',
    url: '/app/my-offers?mock=default',
    ready: async (p) => {
      await text(p, 'I accept the Shoperks Advertiser Terms');
      await p.getByRole('button', { name: 'Turn on Publish offers' }).click();
      await text(p, 'Tick the box to accept the Advertiser Terms');
    },
  },
  {
    name: 'u2/52-turnon-scope-step',
    url: '/app/my-offers?mock=default',
    ready: async (p) => {
      await text(p, 'I accept the Shoperks Advertiser Terms');
      await p.getByLabel('I accept the Shoperks Advertiser Terms').check();
      await p.getByLabel(/Use my own offers' results/).check();
      await p.getByRole('button', { name: 'Turn on Publish offers' }).click();
      await text(p, 'One more step: allow discount codes');
    },
  },
  {
    name: 'u2/53-turnon-to-brand',
    url: '/app/my-offers?mock=default',
    ready: async (p) => {
      await text(p, 'I accept the Shoperks Advertiser Terms');
      await p.getByLabel('I accept the Shoperks Advertiser Terms').check();
      await p.getByRole('button', { name: 'Turn on Publish offers' }).click();
      await text(p, 'One more step: allow discount codes');
      await p.getByRole('button', { name: 'Allow discount codes' }).click();
      await text(p, 'Save brand');
    },
  },
  { name: 'u2/54-myoffers-nolegal', url: '/app/my-offers?mock=nolegal', ready: (p) => text(p, 'Publish offers is not open yet') },
  { name: 'u2/55-myoffers-list', url: '/app/my-offers?mock=adv', ready: (p) => text(p, '15% off at Pahadi Threads').then(() => text(p, 'Coupons used up')) },
  {
    name: 'u2/56-myoffers-paused-toast',
    url: '/app/my-offers?mock=adv',
    ready: async (p) => {
      await text(p, '15% off at Pahadi Threads');
      await p.getByRole('button', { name: 'Pause 15% off at Pahadi Threads' }).click();
      await text(p, 'Offer paused');
    },
  },
  { name: 'u2/57-myoffers-scope-banner', url: '/app/my-offers?mock=adv-scope', ready: (p) => text(p, 'Shoperks needs your OK') },
  { name: 'u2/58-myoffers-no-brand', url: '/app/my-offers?mock=adv-new', ready: (p) => text(p, 'Add brand details') },
  { name: 'u2/59-myoffers-pending', url: '/app/my-offers?mock=adv-pending', ready: (p) => text(p, 'Shoperks checks your first offer') },
  {
    name: 'u2/60-brand-form',
    url: '/app/my-offers/brand?mock=adv-new',
    ready: async (p) => {
      await text(p, 'Save brand');
      // Auto-apply links not live at launch (src/lib/features.ts AUTO_APPLY_AVAILABLE false): no Discount links card.
      if (await p.locator('#brand-link').count()) throw new Error('Discount links card shown while auto-apply is not available');
    },
  },
  {
    name: 'u2/61-brand-errors',
    url: '/app/my-offers/brand?mock=adv-new',
    ready: async (p) => {
      await text(p, 'Store address');
      await p.getByLabel('Store address').fill('pahadi');
      await p.getByLabel('Support email (optional)').fill('nope');
      await p.getByRole('button', { name: 'Save brand' }).click();
      await text(p, 'starting with https://');
    },
  },
  {
    name: 'u2/62-offer-create',
    url: '/app/my-offers?mock=adv',
    ready: async (p) => {
      await text(p, '15% off at Pahadi Threads');
      await p.getByRole('button', { name: 'Create offer' }).click();
      await text(p, 'Every buyer gets at least 21 days');
      await text(p, '10% off at Pahadi Threads');
    },
  },
  {
    name: 'u2/63-offer-validation',
    url: '/app/my-offers?mock=adv',
    ready: async (p) => {
      await text(p, '15% off at Pahadi Threads');
      await p.getByRole('button', { name: 'Create offer' }).click();
      await text(p, 'Every buyer gets at least 21 days');
      await p.getByLabel('Discount (%)').fill('95');
      await p.getByLabel('Only orders over a minimum amount').check();
      await p.getByRole('button', { name: 'Publish offer' }).click();
      await text(p, 'Enter a number between 1 and 90');
    },
  },
  {
    name: 'u2/64-offer-edit-version',
    url: '/app/my-offers?mock=adv',
    ready: async (p) => {
      await text(p, '15% off at Pahadi Threads');
      await p.getByRole('button', { name: 'Edit 15% off at Pahadi Threads' }).click();
      await text(p, 'Version 1');
      await p.getByLabel('Discount (%)').fill('20');
      await text(p, 'This starts a new version of the offer');
    },
  },
  {
    name: 'u2/65-offer-end-confirm',
    url: '/app/my-offers?mock=adv',
    ready: async (p) => {
      await text(p, '15% off at Pahadi Threads');
      await p.getByRole('button', { name: 'Edit 15% off at Pahadi Threads' }).click();
      await text(p, 'Version 1');
      await p.getByRole('button', { name: 'End offer' }).click();
      await text(p, 'End this offer?');
    },
  },
  {
    name: 'u2/66-offer-published',
    url: '/app/my-offers?mock=adv',
    ready: async (p) => {
      await text(p, '15% off at Pahadi Threads');
      await p.getByRole('button', { name: 'Create offer' }).click();
      await text(p, 'Every buyer gets at least 21 days');
      await p.getByRole('button', { name: 'Publish offer' }).click();
      await text(p, 'Offer published. Making codes now');
      await text(p, 'Making codes');
    },
  },
  { name: 'u2/67-home-terms', url: '/app/?mock=terms', ready: (p) => text(p, 'Updated terms') },
  { name: 'u2/68-settings-learning', url: '/app/settings?mock=adv', ready: (p) => text(p, 'On since') },
  // ---- Update 2, WP11: advertiser numbers (Home view switch, offer results page with the WP21 lift slot)
  { name: 'u2/70-home-adv', url: '/app/?mock=adv', ready: async (p) => { await advView(p); await text(p, 'Where your buyers came from'); await text(p, 'claims, '); await text(p, 'Skincare'); } },
  { name: 'u2/71-home-adv-loading', url: '/app/?mock=adv-slow', ready: async (p) => { await advView(p); await wait(600); } },
  { name: 'u2/72-home-adv-error', url: '/app/?mock=adv-error', ready: async (p) => { await advView(p); await text(p, "We couldn't load your numbers"); } },
  { name: 'u2/73-home-adv-empty', url: '/app/?mock=adv-new', ready: async (p) => { await advView(p); await text(p, 'Start by adding your brand details'); } },
  { name: 'u2/74-offer-results', url: '/app/my-offers?mock=adv', ready: async (p) => { await openResults(p, '15% off at Pahadi Threads'); await text(p, 'Codes for this week: 412 left'); await text(p, 'Orders from Shoperks buyers'); await text(p, 'What your coupon adds'); } },
  {
    name: 'u2/75-offer-results-nolift',
    url: '/app/my-offers?mock=adv',
    ready: async (p) => {
      await openResults(p, '₹200 off shawls');
      await text(p, 'Typical days to use the code');
      if (await p.locator('[data-slot="lift-report"]').count()) throw new Error('lift slot shown for an offer not in the test');
    },
  },
  { name: 'u2/76-offer-results-error', url: '/app/my-offers?mock=adv-error', ready: async (p) => { await openResults(p, '15% off at Pahadi Threads'); await text(p, "We couldn't load your numbers"); } },
  { name: 'u2/77-offer-results-ended', url: '/app/my-offers?mock=adv', ready: async (p) => { await openResults(p, '12% off first order'); await text(p, 'This offer has ended'); } },
  // ---- WP21 lift report, integrated into WP11's slot on the offer results page (one report, not on the edit form).
  {
    name: 'u2/78-offer-lift-result',
    url: '/app/my-offers?mock=adv',
    ready: async (p) => {
      await openResults(p, '15% off at Pahadi Threads');
      await text(p, 'Your coupon added about 17 orders per 1,000 views');
      if ((await p.locator('#lift-report').count()) !== 1) throw new Error('expected exactly one lift report');
    },
  },
  {
    name: 'u2/79-offer-lift-not-enough',
    url: '/app/my-offers?mock=adv',
    ready: async (p) => {
      await openResults(p, '10% off scarves');
      await text(p, 'Not enough data yet');
    },
  },
  {
    name: 'u2/80-offer-edit-no-lift',
    url: '/app/my-offers?mock=adv',
    ready: async (p) => {
      await text(p, '15% off at Pahadi Threads');
      await p.getByRole('button', { name: 'Edit 15% off at Pahadi Threads' }).click();
      await p.locator('#f-prefix').waitFor();
      await wait(300);
      // Lift test not offered at launch (src/lib/features.ts LIFT_TEST_AVAILABLE false): no lift card on the form.
      if (await p.locator('#lift').count()) throw new Error('lift card shown while the lift test is not available');
      if (await p.locator('#lift-report').count()) throw new Error('lift report duplicated on the edit form');
    },
  },
];

async function advView(p) {
  await text(p, 'My offers on other shops');
  await p.getByRole('button', { name: 'My offers on other shops' }).click();
  await text(p, 'Your offers on other shops');
}

async function openResults(p, title) {
  await text(p, title);
  await p.getByRole('button', { name: `Results for ${title}` }).click();
  await text(p, 'How buyers get your code');
}

const VIEWPORTS = [
  { tag: 'desktop', width: 1280, height: 900 },
  { tag: 'mobile', width: 390, height: 844 },
];

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'] });
const results = [];
let failed = 0;

for (const vp of VIEWPORTS) {
  for (const s of SCREENS) {
    const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1 });
    await ctx.route(/^https:\/\/admin\.shopify\.com\//, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: 'editor' }));
    const page = await ctx.newPage();
    const errors = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.addInitScript(() => {
      window.__cls = 0;
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value;
      }).observe({ type: 'layout-shift', buffered: true });
      window.__lcp = 0;
      new PerformanceObserver((l) => {
        const e = l.getEntries().at(-1);
        if (e) window.__lcp = e.startTime;
      }).observe({ type: 'largest-contentful-paint', buffered: true });
    });
    let problem = '';
    try {
      await page.goto(BASE + s.url, { waitUntil: 'load' });
      await s.ready(page, ctx);
      await wait(300);
    } catch (e) {
      problem = 'not ready: ' + String(e).split('\n')[0];
    }
    const m = await page.evaluate(() => {
      const named = (el) => (el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.textContent || '').trim().length > 0;
      const unnamed = [...document.querySelectorAll('button, a[href], [role=switch]')].filter((el) => !named(el)).map((el) => el.outerHTML.slice(0, 80));
      const unlabelled = [...document.querySelectorAll('input, select, textarea')].filter((el) => !(el.labels && el.labels.length) && !el.getAttribute('aria-label')).map((el) => el.outerHTML.slice(0, 80));
      return {
        hscroll: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        cls: window.__cls,
        lcp: Math.round(window.__lcp),
        h1: document.querySelectorAll('h1').length,
        unnamed,
        unlabelled,
        storage: localStorage.length + sessionStorage.length,
        cookie: document.cookie,
      };
    });
    await page.screenshot({ path: join(shots, `${s.name}-${vp.tag}.png`), fullPage: true });
    const issues = [];
    if (problem) issues.push(problem);
    if (errors.length) issues.push('console: ' + errors.join(' | '));
    if (m.hscroll) issues.push('horizontal scroll');
    if (m.cls >= 0.1) issues.push(`CLS ${m.cls.toFixed(3)}`);
    if (m.unnamed.length) issues.push('unnamed controls: ' + m.unnamed.join(', '));
    if (m.unlabelled.length) issues.push('unlabelled fields: ' + m.unlabelled.join(', '));
    if (m.storage || m.cookie) issues.push('storage/cookie used');
    if (m.h1 !== 1) issues.push(`h1 count ${m.h1}`);
    if (issues.length) failed++;
    results.push(`${issues.length ? 'FAIL' : 'ok  '} ${vp.tag.padEnd(7)} ${s.name.padEnd(30)} CLS ${m.cls.toFixed(3)} LCP ${m.lcp}ms${issues.length ? '  ' + issues.join('; ') : ''}`);
    await ctx.close();
  }
}

// Keyboard: Tab from page start reaches the first category tile, Space selects it, Enter on Continue submits.
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(BASE + '/app/onboarding?mock=new');
  await text(page, 'Clothing');
  let reached = false;
  for (let i = 0; i < 6 && !reached; i++) {
    await page.keyboard.press('Tab');
    reached = await page.evaluate(() => document.activeElement?.textContent?.includes('Clothing'));
  }
  if (reached) await page.keyboard.press('Space');
  const pressed = await page.evaluate(() => document.activeElement?.getAttribute('aria-pressed'));
  let ok = reached && pressed === 'true';
  if (ok) {
    await page.getByRole('button', { name: 'Continue' }).focus();
    await page.keyboard.press('Enter');
    try {
      await text(page, 'Add the banner to your Thank You page');
    } catch {
      ok = false;
    }
  }
  results.push(`${ok ? 'ok  ' : 'FAIL'} keyboard onboarding step 1 (Tab, Space, Enter)`);
  if (!ok) failed++;
  await ctx.close();
}

await browser.close();
server.kill();
console.log(results.join('\n'));
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
