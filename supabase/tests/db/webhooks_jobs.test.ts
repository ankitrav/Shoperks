// WP2: webhooks function (HMAC, dedupe, app/uninstalled, app/scopes_update) and jobs function.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { BackendDb } from "../../functions/_shared/db.ts";
import { TokenService } from "../../functions/_shared/tokens.ts";
import { handleWebhook } from "../../functions/webhooks/handler.ts";
import { handleJobs } from "../../functions/jobs/handler.ts";
import { FAKE_SECRET, FakeShopify, idToken, SHOP, testKey, webhookRequest } from "../lib/fixtures.ts";
import { newPool, pgRpc, q, resetDb } from "../lib/pg.ts";

let pool: pg.Pool;
let db: BackendDb;
let shopId: number;
const deps = () => ({ db, secret: FAKE_SECRET });

before(async () => {
  await resetDb();
  pool = newPool(20);
  db = new BackendDb(pgRpc(pool));
  shopId = (await db.sessionUpsert(SHOP)).shopId;
  const svc = new TokenService({ db, key: await testKey(), clientId: "c", clientSecret: "s", fetch: new FakeShopify().fetch });
  await svc.getAccessToken(SHOP, shopId, { idToken: await idToken() });
});
after(async () => { await pool?.end(); });

test("bad HMAC returns 401 and stores nothing", async () => {
  const res = await handleWebhook(await webhookRequest({ topic: "app/uninstalled", body: {}, badHmac: true, id: "wh-bad" }), deps());
  assert.equal(res.status, 401);
  assert.equal((await q(pool, "select * from t_webhook_receipt where webhook_id = 'wh-bad'")).length, 0);
  const noSecret = await handleWebhook(await webhookRequest({ topic: "app/uninstalled", body: {} }), { db, secret: undefined });
  assert.equal(noSecret.status, 401);
});

test("missing headers -> 400; GET -> 405", async () => {
  const r = await webhookRequest({ topic: "app/uninstalled", body: {}, shop: "not-a-shop.com" });
  assert.equal((await handleWebhook(r, deps())).status, 400);
  assert.equal((await handleWebhook(new Request("http://x/webhooks"), deps())).status, 405);
});

test("app/scopes_update records granted scopes", async () => {
  const res = await handleWebhook(await webhookRequest({
    topic: "app/scopes_update", id: "wh-scopes", body: { previous: [], current: ["read_orders", "write_discounts"] },
  }), deps());
  assert.equal(res.status, 200);
  const s = await q(pool, "select granted_scopes from t_shop_install where id = $1", [shopId]);
  assert.deepEqual(s, [{ granted_scopes: "read_orders,write_discounts" }]);
  const t = await q(pool, "select scopes from app_private.shop_token where shop_id = $1", [shopId]);
  assert.deepEqual(t, [{ scopes: "read_orders,write_discounts" }]);
});

test("duplicate webhook id is processed once", async () => {
  let calls = 0;
  const countingDb = new BackendDb(async (fn, args) => {
    if (fn === "fn_shop_uninstalled") calls++;
    return pgRpc(pool)(fn, args);
  });
  // Advertiser brand linked to the shop, to check it is deactivated.
  await pool.query(`insert into t_partner_brand (store_type, store_identifier, name, shop_id, categories) values ('shopify', $1, 'Self', $2, '{pets}')`, [SHOP, shopId]);
  const reqs = await Promise.all(Array.from({ length: 5 }, () =>
    webhookRequest({ topic: "app/uninstalled", id: "wh-uninstall-1", body: { id: 1, domain: SHOP } })));
  const res = await Promise.all(reqs.map((r) => handleWebhook(r, { db: countingDb, secret: FAKE_SECRET })));
  assert.ok(res.every((r) => r.status === 200));
  const later = await handleWebhook(await webhookRequest({ topic: "app/uninstalled", id: "wh-uninstall-1", body: { id: 1 } }), { db: countingDb, secret: FAKE_SECRET });
  assert.equal(later.status, 200);
  assert.deepEqual(await later.json(), { ok: true, duplicate: true });
  assert.equal(calls, 1);
  const rec = await q(pool, "select status, attempts from t_webhook_receipt where webhook_id = 'wh-uninstall-1'");
  assert.deepEqual(rec, [{ status: "processed", attempts: 1 }]);
});

test("uninstall deleted the token, marked the shop and stops offers", async () => {
  assert.equal((await q(pool, "select * from app_private.shop_token where shop_id = $1", [shopId])).length, 0);
  const s = await q<{ u: boolean }>(pool, "select uninstalled_at is not null u from t_shop_install where id = $1", [shopId]);
  assert.equal(s[0].u, true);
  assert.deepEqual(await db.hostStatus(SHOP), { status: "host_unknown", shopId });
  const b = await q(pool, "select is_active from t_partner_brand where shop_id = $1", [shopId]);
  assert.deepEqual(b, [{ is_active: false }]);
});

test("reopening the app after reinstall clears uninstalled_at", async () => {
  const s = await db.sessionUpsert(SHOP);
  assert.equal(s.reinstalled, true);
  assert.deepEqual(await db.hostStatus(SHOP), { status: "ok", shopId });
  await pool.query("update t_host_settings set offers_enabled = false where shop_id = $1", [shopId]);
  assert.equal((await db.hostStatus(SHOP)).status, "host_disabled");
  await pool.query("update t_host_settings set offers_enabled = true where shop_id = $1", [shopId]);
  assert.equal((await db.hostStatus("never-installed.myshopify.com")).status, "host_unknown");
});

test("late app/uninstalled (X-Shopify-Triggered-At before the reinstall) is ignored (review L5)", async () => {
  const res = await handleWebhook(await webhookRequest({
    topic: "app/uninstalled", id: "wh-late-1", body: { id: 1 }, triggeredAt: new Date(Date.now() - 3600_000).toISOString(),
  }), deps());
  assert.equal(res.status, 200);
  assert.deepEqual(await db.hostStatus(SHOP), { status: "ok", shopId }, "still installed");
  const r = await q(pool, "select status, triggered_at is not null t from t_webhook_receipt where webhook_id = 'wh-late-1'");
  assert.deepEqual(r, [{ status: "ignored", t: true }]);
});

test("processing failure: receipt kept as failed, 200 returned, retry job reprocesses it", async () => {
  const flaky = new BackendDb(async (fn, args) => {
    if (fn === "fn_shop_scopes_update") throw new Error("db hiccup");
    return pgRpc(pool)(fn, args);
  });
  const res = await handleWebhook(await webhookRequest({ topic: "app/scopes_update", id: "wh-flaky", body: { current: ["read_orders"] } }), { db: flaky, secret: FAKE_SECRET });
  assert.equal(res.status, 200);
  assert.deepEqual(await q(pool, "select status, attempts from t_webhook_receipt where webhook_id = 'wh-flaky'"), [{ status: "failed", attempts: 1 }]);

  await pool.query("update t_webhook_receipt set received_at = now() - interval '5 minutes' where webhook_id = 'wh-flaky'");
  const jobsReq = new Request("http://x/functions/v1/jobs/webhook_retry", { method: "POST", headers: { "x-jobs-secret": "jobs-test-secret" } });
  const jr = await handleJobs(jobsReq, { db, jobsSecret: "jobs-test-secret", tokens: () => { throw new Error("unused"); } });
  assert.equal(jr.status, 200);
  const body = await jr.json();
  assert.equal(body.processed, 1);
  assert.deepEqual(await q(pool, "select status, attempts from t_webhook_receipt where webhook_id = 'wh-flaky'"), [{ status: "processed", attempts: 2 }]);
});

test("unsubscribed topics are stored and marked ignored; U2 order topics are processed (WP10)", async () => {
  const res = await handleWebhook(await webhookRequest({ topic: "products/update", id: "wh-product", body: { id: 1 } }), deps());
  assert.equal(res.status, 200);
  assert.deepEqual(await q(pool, "select status from t_webhook_receipt where webhook_id = 'wh-product'"), [{ status: "ignored" }]);
  const o = await handleWebhook(await webhookRequest({ topic: "orders/create", id: "wh-order", body: { id: 1, total_price: "10.00" } }), deps());
  assert.equal(o.status, 200);
  assert.deepEqual(await q(pool, "select status from t_webhook_receipt where webhook_id = 'wh-order'"), [{ status: "processed" }]);
});

test("receipt store failure returns 500 so Shopify retries", async () => {
  const broken = new BackendDb(async () => { throw new Error("db down"); });
  const res = await handleWebhook(await webhookRequest({ topic: "app/uninstalled", body: {} }), { db: broken, secret: FAKE_SECRET });
  assert.equal(res.status, 500);
});

test("jobs: secret required (constant-time), unknown job 404, keepalive refreshes due tokens", async () => {
  const mk = (path: string, secret?: string) => new Request(`http://x/functions/v1/jobs/${path}`, {
    method: "POST", headers: secret ? { "x-jobs-secret": secret } : {},
  });
  const fake = new FakeShopify();
  const key = await testKey();
  const svc = new TokenService({ db, key, clientId: "c", clientSecret: "s", fetch: fake.fetch });
  const jd = { db, jobsSecret: "jobs-test-secret", tokens: async () => svc };
  assert.equal((await handleJobs(mk("token_keepalive"), jd)).status, 401);
  assert.equal((await handleJobs(mk("token_keepalive", "wrong"), jd)).status, 401);
  assert.equal((await handleJobs(mk("token_keepalive", "jobs-test-secret"), { ...jd, jobsSecret: undefined })).status, 401);
  assert.equal((await handleJobs(mk("constructor", "jobs-test-secret"), jd)).status, 404);

  await svc.getAccessToken(SHOP, shopId, { idToken: await idToken() });
  await pool.query("update app_private.shop_token set last_used_at = now() - interval '70 days' where shop_id = $1", [shopId]);
  const r = await handleJobs(mk("token_keepalive", "jobs-test-secret"), jd);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, job: "token_keepalive", due: 1, refreshed: 1, failed: 0 });
  assert.equal(fake.calls.refresh, 1);
});
