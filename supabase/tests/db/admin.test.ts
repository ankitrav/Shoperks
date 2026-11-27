// WP2: admin function auth (401 invalid_session for every bad token) and /bootstrap end to end.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { BackendDb } from "../../functions/_shared/db.ts";
import { TokenService } from "../../functions/_shared/tokens.ts";
import { type AdminDeps, handleAdmin } from "../../functions/admin/handler.ts";
import { FAKE_API_KEY, FAKE_SECRET, FakeShopify, idToken, SHOP, testKey } from "../lib/fixtures.ts";
import { newPool, pgRpc, q, resetDb } from "../lib/pg.ts";

let pool: pg.Pool;
let db: BackendDb;
let fake: FakeShopify;
let deps: AdminDeps;

before(async () => {
  await resetDb();
  pool = newPool(10);
  db = new BackendDb(pgRpc(pool));
  fake = new FakeShopify();
  const key = await testKey();
  const svc = new TokenService({ db, key, clientId: FAKE_API_KEY, clientSecret: FAKE_SECRET, fetch: fake.fetch });
  deps = { db, tokens: async () => svc, apiKey: FAKE_API_KEY, apiSecret: FAKE_SECRET, fetch: fake.fetch };
});
after(async () => { await pool?.end(); });

const get = (path: string, token?: string) => new Request(`http://x/functions/v1/admin${path}`, {
  headers: token ? { Authorization: `Bearer ${token}` } : {},
});

test("every invalid token gets 401 invalid_session with the App Bridge retry header", async () => {
  const now = Math.floor(Date.now() / 1000);
  const bad = [
    undefined,
    await idToken({}, "attacker-secret"),
    await idToken({ exp: now - 100 }),
    await idToken({ aud: "other-app" }),
    await idToken({ iss: "https://other.myshopify.com/admin" }),
  ];
  for (const t of bad) {
    const r = await handleAdmin(get("/bootstrap", t), deps);
    assert.equal(r.status, 401);
    assert.deepEqual(await r.json(), { error: "invalid_session" });
    assert.equal(r.headers.get("X-Shopify-Retry-Invalid-Session-Request"), "1");
  }
  assert.equal((await q(pool, "select * from t_shop_install where shop_domain = $1", [SHOP])).length, 0);
});

test("unknown route 404", async () => {
  assert.equal((await handleAdmin(get("/nope", await idToken()), deps)).status, 404);
});

test("first /bootstrap: creates shop, exchanges token, stores profile, returns contract shape", async () => {
  const r = await handleAdmin(get("/bootstrap", await idToken()), deps);
  assert.equal(r.status, 200);
  const b = await r.json();
  assert.equal(fake.calls.exchange, 1);
  assert.equal(fake.calls.graphql, 1);
  assert.deepEqual(b.shop, { domain: SHOP, name: "Test Shop", currency: "INR", timezone: "Asia/Kolkata" });
  assert.deepEqual(b.roles, { host: true, advertiser: false });
  assert.deepEqual(b.onboarding, { step: 0, blockSeen: false, categories: [] });
  assert.deepEqual(b.settings, { offersEnabled: true, allowSameCategory: false, approvalMode: "auto", maxOffers: 6, blockedCategories: [] });
  assert.equal(b.summary30d.claims, 0);
  assert.deepEqual(b.scopes, { granted: [], missing: [] });
  assert.equal(b.token, undefined, "token metadata never returned");
  assert.equal(JSON.stringify(b).includes("shpat_"), false);
});

test("second /bootstrap: no Shopify calls (token fresh, profile stored)", async () => {
  const before = { ...fake.calls };
  const r = await handleAdmin(get("/bootstrap", await idToken()), deps);
  assert.equal(r.status, 200);
  assert.deepEqual(fake.calls, before);
});

test("summary30d reads t_daily_metrics for this host only", async () => {
  const id = Number((await q<{ id: string }>(pool, "select id from t_shop_install where shop_domain = $1", [SHOP]))[0].id);
  await pool.query(`insert into t_daily_metrics (day, host_shop_id, brand_id, deal_id, impressions, clicks, claims)
                    values (current_date, $1, 0, 0, 10, 4, 0), (current_date, $1, 2, 2, 0, 0, 2),
                           (current_date - 40, $1, 0, 0, 99, 99, 99), (current_date, 999, 0, 0, 7, 7, 7)`, [id]);
  const b = await (await handleAdmin(get("/bootstrap", await idToken()), deps)).json();
  assert.equal(b.summary30d.impressions, 10);
  assert.equal(b.summary30d.clicks, 4);
  assert.equal(b.summary30d.claims, 2);
});

test("required scope missing is reported (U2 readiness)", async () => {
  const b = await (await handleAdmin(get("/bootstrap", await idToken()), { ...deps, requiredScopes: "read_orders" })).json();
  // FakeShopify grants "" so the new exchange still lacks read_orders.
  assert.deepEqual(b.scopes.missing, ["read_orders"]);
});

test("token exchange failure degrades: bootstrap still 200", async () => {
  const brokenFetch = async () => new Response("down", { status: 503 });
  const key = await testKey();
  const svc = new TokenService({ db, key, clientId: FAKE_API_KEY, clientSecret: FAKE_SECRET, fetch: brokenFetch });
  const tok = await idToken({ dest: "https://new-shop.myshopify.com", iss: "https://new-shop.myshopify.com/admin" });
  const r = await handleAdmin(get("/bootstrap", tok), { ...deps, tokens: async () => svc, fetch: brokenFetch });
  assert.equal(r.status, 200);
  const b = await r.json();
  assert.equal(b.shop.domain, "new-shop.myshopify.com");
  assert.equal(b.shop.name, null);
});

test("CORS only for the shoperks origin; OPTIONS preflight 204", async () => {
  const pre = await handleAdmin(new Request("http://x/admin/bootstrap", { method: "OPTIONS", headers: { Origin: "https://www.shoperks.in" } }), deps);
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("Access-Control-Allow-Origin"), "https://www.shoperks.in");
  const evil = await handleAdmin(new Request("http://x/admin/bootstrap", { headers: { Origin: "https://evil.example" } }), deps);
  assert.equal(evil.headers.get("Access-Control-Allow-Origin"), null);
});
