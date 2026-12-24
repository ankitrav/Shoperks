// Listing screenshots, 1600x900, from the real portal and admin UI with invented brands. Run: node admin-app/build.mjs --mock first.
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url)), root = join(here, '../../..'), out = join(here, 'screenshots');
mkdirSync(out, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const srv = spawn(process.execPath, [join(root, 'admin-app/serve.mjs'), 'dist-mock'], { env: { ...process.env, PORT: '4188' }, stdio: 'pipe' });
await new Promise((r) => srv.stdout.once('data', r));
const SITE = 'https://www.shoperks.in', iso = (d) => new Date(Date.now() + d * 864e5).toISOString();
const mk = (id, name, title, description, value) => ({ dealId: id, mode: 'coupon', title, description, validityDays: 21, expiresAt: iso(27),
  discount: { type: 'percentage', value, minSubtotal: 0, currency: 'USD' }, brand: { id, name, website: 'https://brand.example.com' } });
const O = [mk(1, 'Juniper Footwear', '15% off your first pair', 'Everyday shoes in natural colors.', 15), mk(2, 'Tidewick Candles', '10% off any candle', 'Hand-poured soy candles.', 10), mk(3, 'Marlow Bags', '20% off canvas totes', 'Canvas bags made to last.', 20)];
const claim = { code: 'SP7K3M9QXR', title: O[0].title, brand: O[0].brand, validTill: iso(27), expiresAt: iso(27), linkMode: 'copy', shopUrl: 'https://brand.example.com/' };
const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'] });
async function shot(name, vp, dsf, url, ready) {
  const ctx = await b.newContext({ viewport: vp, deviceScaleFactor: dsf, locale: 'en-US' });
  await ctx.route((u) => u.origin !== 'http://127.0.0.1:4188', async (r) => {
    const u = new URL(r.request().url());
    if (u.origin === SITE) return r.fulfill(u.pathname.endsWith('.png') || u.pathname.endsWith('.ico') ? { contentType: 'image/png', body: readFileSync('/home/claude/shoperks-website/public/gift-icon.png') } : { contentType: 'text/html', body: readFileSync(join(root, 'portal-site/rewards.html')) });
    if (u.pathname.endsWith('/api/offers')) return r.fulfill({ json: { offers: O, pid: 'abc' } });
    if (u.pathname.endsWith('/api/claim')) return r.fulfill({ json: claim });
    if (u.pathname.includes('/api/')) return r.fulfill({ status: 201, json: { ok: true } });
    return r.abort();
  });
  const p = await ctx.newPage(); await p.goto(url); await ready(p); await p.evaluate(() => { const e = [...document.querySelectorAll('body *')].filter((x) => x.textContent.includes('(mock data)')).pop(); (e?.closest('header, nav') || e?.parentElement)?.remove(); }); await p.mouse.move(0, 0); await p.waitForTimeout(500);
  await p.screenshot({ path: join(out, name + '.png') }); await ctx.close(); console.log(name);
}
const P = { width: 1000, height: 563 }, A = { width: 1280, height: 720 }, L = 'http://127.0.0.1:4188';
const t = (p, s) => p.getByText(s).first().waitFor();
await shot('2-rewards-page', P, 1.6, SITE + '/rewards.html?pid=abc', (p) => p.waitForSelector('#grid button[data-i]'));
await shot('3-single-use-code', P, 1.6, SITE + '/rewards.html?pid=abc', async (p) => { await p.click('#grid button[data-i]'); await p.fill('#em', 'buyer@example.com'); await p.check('#cs'); await p.click('#go'); await p.waitForSelector('#cp'); });
await shot('4-brand-controls', A, 1.25, L + '/app/offers?mock=default', (p) => t(p, 'Blue Pine Socks'));
await shot('5-create-offer', A, 1.25, L + '/app/my-offers?mock=adv', async (p) => { await t(p, '15% off at Pahadi Threads'); await p.getByRole('button', { name: 'Create offer' }).click(); await t(p, 'Every buyer gets at least 21 days'); });
await b.close(); srv.kill();
