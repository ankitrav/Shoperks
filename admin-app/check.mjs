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
const PORT = 4173;
const BASE = `http://127.0.0.1:${PORT}`;
const shots = process.env.CHECK_SHOTS_DIR || join(here, '../docs/v2/ui/screenshots'); // test-all.sh points this at a temp dir
mkdirSync(shots, { recursive: true });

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
  { name: '30-settings', url: '/app/settings?mock=default', ready: (p) => text(p, 'Coming soon') },
  { name: '40-privacy', url: '/app/privacy?mock=default', ready: (p) => text(p, 'The short version') },
  { name: '41-help', url: '/app/help?mock=default', ready: (p) => text(p, 'Common questions') },
];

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
    results.push(`${issues.length ? 'FAIL' : 'ok  '} ${vp.tag.padEnd(7)} ${s.name.padEnd(24)} CLS ${m.cls.toFixed(3)} LCP ${m.lcp}ms${issues.length ? '  ' + issues.join('; ') : ''}`);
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
