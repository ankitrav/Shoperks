// WP19: reminder outbox (migration 018), jobs/email_reminders with the MOCK sender only, /unsubscribe with signed
// tokens; WP18: jobs/discount_link_probe with a fake fetch. Local Postgres only; no email or HTTP request leaves.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { handleClaim, handleIngest, handleUnsubscribe, RATE_LIMITS, sha256Hex, UNSUB_TEXT } from '../lib/handlers.ts';
import { MockSender, ResendSender } from '../../_shared/email.ts';
import { signUnsubToken } from '../../_shared/unsub.ts';
import { BackendDb } from '../../_shared/db.ts';
import { handleJobs } from '../../jobs/handler.ts';
import { runEmailReminders } from '../../jobs/email_reminders.ts';
import * as h from './helpers.mjs';

const HOST = 'rem-host.myshopify.com';
const SECRET = 'unsub-test-secret';
const ENV = { UNSUB_SECRET: SECRET, PUBLIC_API_BASE: 'https://api.test/functions/v1/api', PORTAL_BASE: 'https://portal.test' };
const EM_DASH = String.fromCharCode(0x2014);
let pool, rpc, H, A, dA;
let seq = 9500;

before(async () => { const db = await h.setupDb(); pool = db.pool; rpc = db.rpc; });
after(async () => { await pool.end(); });
beforeEach(async () => {
  await h.reset(pool);
  await pool.query('truncate t_api_rate, t_email_suppression restart identity cascade');
  await pool.query(`update t_feature_flag set enabled = true where key in ('expiry_reminders', 'auto_apply_links')`);
  await pool.query(`update t_targeting_config set value = '{"reminder_days_before":3,"daily_cap":90}' where key = 'email'`);
  H = await h.shop(pool, HOST, { categories: ['beauty_skincare'], currency: 'INR' });
  await rpc('fn_legal_accept', { p_shop_id: H, p_doc: 'host_terms', p_version: h.CONSENT_VERSION, p_user: '42' });
  A = await h.brand(pool, 'Alpha', { categories: ['fashion_apparel'], website: 'https://alpha.example.com' });
  dA = await h.deal(pool, A, { code: 'ALPHA10', validTill: new Date(Date.now() + 20 * 86400e3).toISOString() });
});

async function claim({ reminder = true, email } = {}) {
  const id = String(++seq);
  const pid = (await handleIngest(rpc, { storeType: 'shopify', shopDomain: HOST, orderIdentifier: id })).body.pid;
  const em = email ?? `buyer${seq}@example.com`;
  const extra = reminder ? { reminder: true, reminderVersion: h.CONSENT_VERSION } : {};
  const r = await handleClaim(rpc, { pid, dealId: dA, email: em, consent: true, consentVersion: h.CONSENT_VERSION, ...extra });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const a = (await pool.query('select id from t_coupon_allocation where order_public_id = $1', [pid])).rows[0];
  return { pid, email: em, allocId: Number(a.id) };
}
const outbox = async () => (await pool.query('select * from t_email_outbox order by id')).rows;
const makeDue = () => pool.query(`update t_email_outbox set due_at = now() - interval '1 minute' where status = 'queued'`);
const run = (sender, env = ENV) => runEmailReminders({ rpc, sender, env });

describe('queueing', () => {
  test('a claim with the reminder box ticked queues one reminder due 3 days before expiry; without it, none', async () => {
    const c = await claim();
    await claim({ reminder: false });
    const rows = await outbox();
    assert.equal(rows.length, 1);
    assert.equal(Number(rows[0].allocation_id), c.allocId);
    const { rows: [x] } = await pool.query(`select o.due_at, a.expires_at from t_email_outbox o join t_coupon_allocation a on a.id = o.allocation_id`);
    assert.equal(x.expires_at.getTime() - x.due_at.getTime(), 3 * 86400e3);
  });

  test('not queued when fewer than 1 day would be left at the earliest send time', async () => {
    const c = await claim({ reminder: false });
    await pool.query(`update t_coupon_allocation set reminder_consent = true, expires_at = now() + interval '36 hours' where id = $1`, [c.allocId]);
    assert.equal((await outbox()).length, 0);
    await pool.query(`update t_coupon_allocation set expires_at = now() + interval '60 hours' where id = $1`, [c.allocId]);
    assert.equal((await outbox()).length, 1, 'with 60 h left it is queued (due after 1 day)');
  });
});

describe('sending (mock sender only)', () => {
  test('due reminder is sent once with code, date, link, unsubscribe headers; a second run sends nothing', async () => {
    const c = await claim();
    await makeDue();
    const mock = new MockSender();
    const r1 = await run(mock);
    assert.equal(r1.sent, 1);
    assert.equal(mock.sent.length, 1);
    const m = mock.sent[0];
    assert.equal(m.to, c.email);
    assert.match(m.subject, /^Your Alpha coupon expires on \d{1,2} [A-Z][a-z]+ 20\d{2}$/);
    assert.match(m.text, /Code: ALPHA10/);
    assert.match(m.text, /Shop at Alpha: https:\/\/alpha\.example\.com\//);
    assert.match(m.text, /Unsubscribe: https:\/\/portal\.test\/unsubscribe\.html\?t=/);
    assert.match(m.headers['List-Unsubscribe'], /^<https:\/\/api\.test\/functions\/v1\/api\/unsubscribe\?t=[A-Za-z0-9_.%-]+>$/);
    assert.equal(m.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
    assert.ok(!m.text.includes(HOST) && !m.html.includes(HOST), 'no host store name');
    assert.ok(![m.subject, m.text, m.html].some((p) => p.includes(EM_DASH)));
    const [row] = await outbox();
    assert.deepEqual([row.status, row.provider, row.provider_message_id], ['sent', 'mock', 'mock_1']);
    const r2 = await run(mock);
    assert.equal(r2.sent, 0);
    assert.equal(mock.sent.length, 1);
  });

  test('two runs at the same time: every due reminder exactly once', async () => {
    for (let i = 0; i < 8; i++) await claim();
    await makeDue();
    const mock = new MockSender();
    const [a, b] = await Promise.all([run(mock), run(mock)]);
    assert.equal(a.sent + b.sent, 8);
    assert.equal(mock.sent.length, 8);
    assert.equal(new Set(mock.sent.map((m) => m.to)).size, 8);
    assert.ok((await outbox()).every((r) => r.status === 'sent' && r.attempts === 1));
  });

  test('flag off: nothing is handed out; not yet due: nothing is sent', async () => {
    await claim();
    const mock = new MockSender();
    assert.equal((await run(mock)).picked, 0, 'not due yet');
    await makeDue();
    await pool.query(`update t_feature_flag set enabled = false where key = 'expiry_reminders'`);
    assert.equal((await run(mock)).picked, 0);
    assert.equal((await outbox())[0].status, 'queued');
    assert.equal(mock.sent.length, 0);
  });

  test('each skip reason produces no email', async () => {
    const unsub = await claim();
    const redeemed = await claim();
    const late = await claim();
    const purged = await claim();
    await makeDue();
    await rpc('fn_email_unsubscribe', { p_contact_hash: await sha256Hex(unsub.email), p_reason: 'unsubscribe' });
    await pool.query(`update t_coupon_allocation set status = 'redeemed' where id = $1`, [redeemed.allocId]);
    await pool.query(`update t_coupon_allocation set expires_at = now() + interval '6 hours' where id = $1`, [late.allocId]);
    await pool.query(`update t_email_outbox set due_at = now() - interval '1 minute'`);
    await rpc('fn_customer_redact', { p_shop_domain: HOST, p_email: purged.email, p_contact_hash: '' });
    const mock = new MockSender();
    await run(mock);
    assert.equal(mock.sent.length, 0);
    const reasons = Object.fromEntries((await pool.query(
      `select a.id, o.skip_reason from t_email_outbox o join t_coupon_allocation a on a.id = o.allocation_id`)).rows.map((r) => [Number(r.id), r.skip_reason]));
    assert.deepEqual(reasons, { [unsub.allocId]: 'unsubscribed', [redeemed.allocId]: 'redeemed', [late.allocId]: 'too_late', [purged.allocId]: 'purged' });
    // the redacted buyer is suppressed for later claims too
    assert.equal((await pool.query(`select reason from t_email_suppression where contact_hash = $1`, [await sha256Hex(purged.email)])).rows[0].reason, 'redact');
  });

  test('host without accepted host terms (or revoked) is skipped (API Terms 6.2.6 gate)', async () => {
    await claim();
    await makeDue();
    await rpc('fn_legal_revoke', { p_shop_id: H, p_doc: 'host_terms', p_user: '42' });
    const mock = new MockSender();
    await run(mock);
    assert.equal(mock.sent.length, 0);
    assert.equal((await outbox())[0].skip_reason, 'host_terms');
  });

  test('daily cap is respected across runs', async () => {
    await pool.query(`update t_targeting_config set value = '{"reminder_days_before":3,"daily_cap":2}' where key = 'email'`);
    for (let i = 0; i < 3; i++) await claim();
    await makeDue();
    const mock = new MockSender();
    assert.equal((await run(mock)).sent, 2);
    assert.equal((await run(mock)).sent, 0);
    assert.equal((await outbox()).filter((r) => r.status === 'queued').length, 1, 'the rest waits for tomorrow');
  });

  test('provider failure: back in the queue an hour later, failed for good after 3 attempts', async () => {
    await claim();
    await makeDue();
    const mock = new MockSender();
    for (let i = 1; i <= 3; i++) {
      mock.failNext = 1;
      const r = await run(mock);
      assert.equal(r.failed, 1);
      const [row] = await outbox();
      assert.equal(row.attempts, i);
      assert.equal(row.status, i < 3 ? 'queued' : 'failed');
      if (i < 3) { assert.ok(row.due_at > new Date(Date.now() + 50 * 60e3)); await makeDue(); }
    }
    assert.equal(mock.sent.length, 0);
  });

  test('a run that died while sending gives the row back after 2 hours; the idempotency key stops a double send', async () => {
    await claim();
    await makeDue();
    const mock = new MockSender();
    await run(mock);
    await pool.query(`update t_email_outbox set status = 'sending', sent_at = null, locked_at = now() - interval '3 hours'`);
    const r = await run(mock);
    assert.equal(r.sent, 1);
    assert.equal(mock.sent.length, 1, 'same key rem:<id>, one message');
  });

  test('a real provider is never used without the postal address; missing unsubscribe secret blocks too', async () => {
    await claim();
    await makeDue();
    const neverFetch = async () => { throw new Error('network must not be used'); };
    const r = await run(new ResendSender('re_fake', neverFetch), ENV);
    assert.equal(r.blocked, 'postal_address_missing');
    assert.equal((await outbox())[0].status, 'queued', 'nothing claimed');
    assert.equal((await run(new MockSender(), { ...ENV, UNSUB_SECRET: '' })).blocked, 'unsub_secret_missing');
  });

  test('jobs function routes email_reminders (secret required) and purges rows older than 13 months', async () => {
    await claim();
    await makeDue();
    // an old row on a separate claim
    const old = await claim({ reminder: false });
    await pool.query(`insert into t_email_outbox (allocation_id, kind, due_at, status, created_at) values ($1, 'expiry_reminder', now(), 'sent', now() - interval '14 months')`, [old.allocId]);
    const mock = new MockSender();
    const deps = { db: new BackendDb(rpc), jobsSecret: 'js', tokens: () => { throw new Error('unused'); }, env: ENV, email: () => mock };
    const req = (s) => new Request('http://x/functions/v1/jobs/email_reminders', { method: 'POST', headers: s ? { 'x-jobs-secret': s } : {} });
    assert.equal((await handleJobs(req('nope'), deps)).status, 401);
    const res = await handleJobs(req('js'), deps);
    const j = await res.json();
    assert.equal(res.status, 200);
    assert.deepEqual([j.job, j.sent, j.purged, j.provider], ['email_reminders', 1, 1, 'mock']);
  });
});

describe('unsubscribe', () => {
  test('valid token suppresses the contact and skips queued reminders; answer is always the same 200 text', async () => {
    const c = await claim();
    const hash = await sha256Hex(c.email);
    const bad = await handleUnsubscribe(rpc, (await signUnsubToken('other-secret', hash)), {}, SECRET);
    assert.deepEqual(bad, { status: 200, text: UNSUB_TEXT });
    assert.equal((await pool.query('select count(*)::int n from t_email_suppression')).rows[0].n, 0, 'tampered token: no effect');
    assert.deepEqual(await handleUnsubscribe(rpc, null, {}, SECRET), { status: 200, text: UNSUB_TEXT });
    const ok = await handleUnsubscribe(rpc, await signUnsubToken(SECRET, hash), {}, SECRET);
    assert.deepEqual(ok, { status: 200, text: UNSUB_TEXT });
    assert.equal((await pool.query('select reason from t_email_suppression where contact_hash = $1', [hash])).rows[0].reason, 'unsubscribe');
    assert.equal((await outbox())[0].skip_reason, 'unsubscribed');
    assert.ok(!UNSUB_TEXT.includes(EM_DASH));
  });

  test('30 per IP per hour: over the limit nothing changes, same answer', async () => {
    const meta = { ipHash: 'ip-unsub' };
    const [limit] = RATE_LIMITS.unsubPerIp;
    for (let i = 0; i < limit; i++) await handleUnsubscribe(rpc, 'garbage', meta, SECRET);
    const c = await claim();
    const hash = await sha256Hex(c.email);
    const r = await handleUnsubscribe(rpc, await signUnsubToken(SECRET, hash), meta, SECRET);
    assert.deepEqual(r, { status: 200, text: UNSUB_TEXT });
    assert.equal((await pool.query('select count(*)::int n from t_email_suppression')).rows[0].n, 0);
  });
});

describe('discount link probe job', () => {
  test('advertiser brands are probed on their primary domain and stored as auto or copy', async () => {
    const s1 = await h.shop(pool, 'adv1.myshopify.com', { categories: ['gifts'] });
    const s2 = await h.shop(pool, 'adv2.myshopify.com', { categories: ['gifts'] });
    await pool.query(`update t_shop_install set primary_domain = 'shop-one.example.com' where id = $1`, [s1]);
    await pool.query(`update t_shop_install set primary_domain = 'headless.example.com' where id = $1`, [s2]);
    const b1 = await h.brand(pool, 'One', { categories: ['gifts'], shopId: s1 });
    const b2 = await h.brand(pool, 'Two', { categories: ['gifts'], shopId: s2 });
    const seen = [];
    const fakeFetch = async (url, init) => {
      seen.push([url, init.redirect]);
      return url.startsWith('https://shop-one.example.com/')
        ? new Response(null, { status: 302, headers: { Location: 'https://shop-one.example.com/' } })
        : new Response('not found', { status: 404 });
    };
    const deps = { db: new BackendDb(rpc), jobsSecret: 'js', tokens: () => { throw new Error('unused'); }, fetch: fakeFetch };
    const res = await handleJobs(new Request('http://x/jobs/discount_link_probe', { method: 'POST', headers: { 'x-jobs-secret': 'js' } }), deps);
    assert.deepEqual(await res.json(), { ok: true, job: 'discount_link_probe', checked: 2, auto: 1, copy: 1 });
    assert.deepEqual(seen.map((x) => x[1]), ['manual', 'manual']);
    assert.ok(seen.every(([u]) => u.includes('/discount/SPPROBE?redirect=%2F')));
    const { rows } = await pool.query('select id, discount_link_mode m, discount_link_host host, discount_link_checked_at t from t_partner_brand where id = any($1) order by id', [[b1, b2]]);
    assert.deepEqual(rows.map((r) => [Number(r.id), r.m, r.host]), [[b1, 'auto', 'shop-one.example.com'], [b2, 'copy', 'headless.example.com']]);
    assert.ok(rows.every((r) => r.t));
    // checked recently: not probed again on the next daily run
    const again = await handleJobs(new Request('http://x/jobs/discount_link_probe', { method: 'POST', headers: { 'x-jobs-secret': 'js' } }), deps);
    assert.equal((await again.json()).checked, 0);
  });
});
