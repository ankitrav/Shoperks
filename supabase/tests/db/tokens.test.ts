// WP2: token storage is encrypted, exchange/refresh are single-flight under one lease, keepalive.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { BackendDb } from "../../functions/_shared/db.ts";
import { TokenService, TokenUnavailableError } from "../../functions/_shared/tokens.ts";
import { FakeShopify, idToken, SHOP, testKey } from "../lib/fixtures.ts";
import { newPool, pgRpc, q, resetDb } from "../lib/pg.ts";

let pool: pg.Pool;
let db: BackendDb;
let key: CryptoKey;
let shopId: number;

function service(fake: FakeShopify, over: Partial<ConstructorParameters<typeof TokenService>[0]> = {}) {
  return new TokenService({
    db, key, clientId: "cid", clientSecret: "csecret", fetch: fake.fetch,
    sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 50))), ...over,
  });
}

before(async () => {
  await resetDb();
  pool = newPool(30);
  db = new BackendDb(pgRpc(pool));
  key = await testKey();
  shopId = (await db.sessionUpsert(SHOP)).shopId;
});
after(async () => { await pool?.end(); });

test("first exchange stores tokens encrypted (no plaintext in the DB), sends expiring=1", async () => {
  const fake = new FakeShopify();
  const t = await service(fake).getAccessToken(SHOP, shopId, { idToken: await idToken() });
  assert.equal(t.accessToken, "shpat_access_1");
  assert.equal(fake.calls.exchange, 1);
  assert.equal(fake.lastExchangeBody?.expiring, "1");
  assert.equal(fake.lastExchangeBody?.requested_token_type, "urn:shopify:params:oauth:token-type:offline-access-token");
  const raw = await q<{ a: Buffer; r: Buffer }>(pool, "select access_token_enc a, refresh_token_enc r from app_private.shop_token where shop_id = $1", [shopId]);
  assert.equal(raw.length, 1);
  for (const buf of [raw[0].a, raw[0].r]) {
    const s = buf.toString("latin1");
    assert.ok(!s.includes("shpat_") && !s.includes("shprt_"), "plaintext token in DB");
    assert.ok(buf.length >= 12 + 16 + 10);
  }
  const dump = await q(pool, "select row_to_json(t)::text j from app_private.shop_token t");
  assert.ok(!JSON.stringify(dump).includes("shpat_access_1"));
});

test("fresh token is served from the DB without calling Shopify", async () => {
  const fake = new FakeShopify();
  const t = await service(fake).getAccessToken(SHOP, shopId, { idToken: await idToken() });
  assert.equal(t.accessToken, "shpat_access_1");
  assert.deepEqual(fake.calls, { exchange: 0, refresh: 0, graphql: 0 });
});

test("20 concurrent callers with an expiring token: exactly one refresh under one lease", async () => {
  await pool.query("update app_private.shop_token set access_expires_at = now() + interval '1 minute' where shop_id = $1", [shopId]);
  const fake = new FakeShopify();
  fake.seq = 100;
  fake.delayMs = 150; // hold the lease while others arrive
  const results = await Promise.all(Array.from({ length: 20 }, () => service(fake).getAccessToken(SHOP, shopId)));
  assert.equal(fake.calls.refresh, 1);
  assert.equal(fake.calls.exchange, 0);
  assert.ok(results.every((r) => r.accessToken === "shpat_access_101"));
  const lease = await q(pool, "select count(*)::int n from app_private.token_lease where shop_id = $1", [shopId]);
  assert.equal((lease[0] as { n: number }).n, 0, "lease released");
});

test("concurrent first exchange for a new shop: one exchange", async () => {
  const s2 = (await db.sessionUpsert("second-shop.myshopify.com")).shopId;
  const fake = new FakeShopify();
  fake.delayMs = 100;
  const tok = await idToken({ dest: "https://second-shop.myshopify.com", iss: "https://second-shop.myshopify.com/admin" });
  const res = await Promise.all(Array.from({ length: 10 }, () =>
    service(fake).getAccessToken("second-shop.myshopify.com", s2, { idToken: tok })));
  assert.equal(fake.calls.exchange, 1);
  assert.equal(new Set(res.map((r) => r.accessToken)).size, 1);
});

test("missing required scope triggers a new exchange when an ID token is present", async () => {
  const fake = new FakeShopify();
  fake.scope = "read_orders";
  const t = await service(fake).getAccessToken(SHOP, shopId, { idToken: await idToken(), requiredScopes: "read_orders" });
  assert.equal(fake.calls.exchange, 1);
  assert.equal(t.scopes, "read_orders");
  const g = await q(pool, "select granted_scopes from t_shop_install where id = $1", [shopId]);
  assert.deepEqual(g, [{ granted_scopes: "read_orders" }]);
});

test("background caller without a token or ID token gets TokenUnavailableError", async () => {
  const s3 = (await db.sessionUpsert("third-shop.myshopify.com")).shopId;
  await assert.rejects(service(new FakeShopify()).getAccessToken("third-shop.myshopify.com", s3),
    (e: unknown) => e instanceof TokenUnavailableError && e.reason === "no_token");
});

test("failed exchange releases the lease and surfaces the Shopify error code", async () => {
  const s4 = (await db.sessionUpsert("fourth-shop.myshopify.com")).shopId;
  const fake = new FakeShopify();
  fake.failExchange = true;
  await assert.rejects(service(fake).getAccessToken("fourth-shop.myshopify.com", s4, { idToken: "x" }),
    (e: unknown) => e instanceof TokenUnavailableError && e.reason === "invalid_subject_token");
  const lease = await q(pool, "select count(*)::int n from app_private.token_lease where shop_id = $1", [s4]);
  assert.equal((lease[0] as { n: number }).n, 0);
});

test("keepalive selects tokens unused for 60 days and refreshNow refreshes them", async () => {
  await pool.query("update app_private.shop_token set last_used_at = now() - interval '61 days' where shop_id = $1", [shopId]);
  const due = await db.tokensForKeepalive();
  assert.deepEqual(due.map((d) => d.shopId), [shopId]);
  const fake = new FakeShopify();
  fake.seq = 500;
  const t = await service(fake).refreshNow(SHOP, shopId);
  assert.equal(fake.calls.refresh, 1);
  assert.equal(t.accessToken, "shpat_access_501");
  assert.equal((await db.tokensForKeepalive()).length, 0);
});

test("ciphertext is bound to its shop (row swap cannot decrypt)", async () => {
  const s2 = (await db.sessionUpsert("second-shop.myshopify.com")).shopId;
  await pool.query(`update app_private.shop_token set access_token_enc = (select access_token_enc from app_private.shop_token where shop_id = $1),
                    access_expires_at = now() + interval '1 hour' where shop_id = $2`, [shopId, s2]);
  await assert.rejects(service(new FakeShopify()).getAccessToken("second-shop.myshopify.com", s2));
});

// Review M4: a rejected refresh token must not lock the merchant out for 90 days.
test("refresh rejected (invalid_grant) with an ID token: falls back to one token exchange", async () => {
  const s5 = (await db.sessionUpsert("fifth-shop.myshopify.com")).shopId;
  const fake = new FakeShopify();
  const tok = await idToken({ dest: "https://fifth-shop.myshopify.com", iss: "https://fifth-shop.myshopify.com/admin" });
  await service(fake).getAccessToken("fifth-shop.myshopify.com", s5, { idToken: tok });
  await pool.query("update app_private.shop_token set access_expires_at = now() + interval '1 minute' where shop_id = $1", [s5]);
  fake.failRefresh = true;
  const t = await service(fake).getAccessToken("fifth-shop.myshopify.com", s5, { idToken: tok });
  assert.equal(fake.calls.refresh, 1);
  assert.equal(fake.calls.exchange, 2);
  assert.equal(t.accessToken, "shpat_access_2");
  // Background callers (no ID token) still surface the error instead of looping.
  await pool.query("update app_private.shop_token set access_expires_at = now() + interval '1 minute' where shop_id = $1", [s5]);
  await assert.rejects(service(fake).getAccessToken("fifth-shop.myshopify.com", s5),
    (e: unknown) => e instanceof TokenUnavailableError && e.reason === "invalid_grant");
});

test("refresh rejected and exchange refused too: the dead token is deleted, lease released", async () => {
  const s6 = (await db.sessionUpsert("sixth-shop.myshopify.com")).shopId;
  const fake = new FakeShopify();
  await service(fake).getAccessToken("sixth-shop.myshopify.com", s6, { idToken: "x" });
  await pool.query("update app_private.shop_token set access_expires_at = now() + interval '1 minute' where shop_id = $1", [s6]);
  fake.failRefresh = true;
  fake.failExchange = true;
  await assert.rejects(service(fake).getAccessToken("sixth-shop.myshopify.com", s6, { idToken: "x" }),
    (e: unknown) => e instanceof TokenUnavailableError && e.reason === "invalid_subject_token");
  assert.equal((await q<{ n: number }>(pool, "select count(*)::int n from app_private.shop_token where shop_id = $1", [s6]))[0].n, 0);
  assert.equal((await q<{ n: number }>(pool, "select count(*)::int n from app_private.token_lease where shop_id = $1", [s6]))[0].n, 0);
});

test("forceExchange skips a fresh stored token (GraphQL said 401) and needs an ID token", async () => {
  const s7 = (await db.sessionUpsert("seventh-shop.myshopify.com")).shopId;
  const fake = new FakeShopify();
  const first = await service(fake).getAccessToken("seventh-shop.myshopify.com", s7, { idToken: "x" });
  const again = await service(fake).getAccessToken("seventh-shop.myshopify.com", s7, { idToken: "x", forceExchange: true });
  assert.notEqual(again.accessToken, first.accessToken);
  assert.equal(fake.calls.exchange, 2);
  await assert.rejects(service(fake).getAccessToken("seventh-shop.myshopify.com", s7, { forceExchange: true }),
    (e: unknown) => e instanceof TokenUnavailableError && e.reason === "no_id_token");
});
