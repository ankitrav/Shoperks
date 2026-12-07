// Review H1, L6, L7, M4: the Thank You banner is strictly opt-in. The admin writes the
// $app:shoperks/config metafield {"enabled":true} only while the shop is live (category saved, offers
// on, installed) and {"enabled":false} otherwise; /bootstrap re-syncs it. Real local DB, fake Shopify.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { BackendDb } from "../../functions/_shared/db.ts";
import { TokenService } from "../../functions/_shared/tokens.ts";
import { type AdminDeps, handleAdmin } from "../../functions/admin/handler.ts";
import { FAKE_API_KEY, FAKE_SECRET, FakeShopify, idToken, testKey } from "../lib/fixtures.ts";
import { newPool, pgRpc, q, resetDb } from "../lib/pg.ts";

let pool: pg.Pool;
let db: BackendDb;
let fake: FakeShopify;
let deps: AdminDeps;
let writes: string[] = [];
let failWrites = false;
let n = 0;
let shop = "";

before(async () => {
  await resetDb({ seed: false });
  pool = newPool(10);
  db = new BackendDb(pgRpc(pool));
});
after(async () => { await pool?.end(); });

beforeEach(async () => {
  shop = `banner-${++n}.myshopify.com`;
  writes = [];
  failWrites = false;
  fake = new FakeShopify();
  const fetch = async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (url.includes("/graphql.json") && String(body.query).includes("metafieldsSet")) {
      const token = new Headers(init?.headers).get("X-Shopify-Access-Token") ?? "";
      if (fake.revoked.has(token)) return new Response("{}", { status: 401 });
      if (!failWrites) writes.push(...body.variables.metafields.map((m: { value: string }) => m.value));
      return Response.json({ data: { metafieldsSet: { metafields: [], userErrors: failWrites ? [{ message: "nope" }] : [] } } });
    }
    return fake.fetch(url, init);
  };
  const svc = new TokenService({ db, key: await testKey(), clientId: FAKE_API_KEY, clientSecret: FAKE_SECRET, fetch });
  deps = { db, tokens: async () => svc, apiKey: FAKE_API_KEY, apiSecret: FAKE_SECRET, fetch };
});

async function call(method: string, path: string, body?: unknown) {
  const tok = await idToken({ dest: `https://${shop}`, iss: `https://${shop}/admin` });
  const r = await handleAdmin(new Request(`http://x/functions/v1/admin${path}`, {
    method,
    headers: { Authorization: `Bearer ${tok}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), deps);
  return { status: r.status, body: await r.json() };
}
const OFF = '{"enabled":false}';
const ON = '{"enabled":true}';
const shopId = async () => Number((await q<{ id: string }>(pool, "select id from t_shop_install where shop_domain = $1", [shop]))[0].id);

test("fresh install: first /bootstrap writes enabled:false (no category), the second writes nothing", async () => {
  assert.equal((await call("GET", "/bootstrap")).status, 200);
  assert.deepEqual(writes, [OFF]);
  await call("GET", "/bootstrap");
  assert.deepEqual(writes, [OFF], "already in sync: no Shopify call on every poll");
});

test("saving the first category turns the banner on; Skip (no category) keeps it hidden", async () => {
  await call("GET", "/bootstrap");
  await call("POST", "/onboarding/complete");               // "Skip for now" then finish: still no category
  await call("GET", "/bootstrap");
  assert.deepEqual(writes, [OFF]);
  const r = await call("POST", "/onboarding/category", { categories: ["beauty_skincare"] });
  assert.deepEqual(r.body, { ok: true, step: 3 });
  assert.deepEqual(writes, [OFF, ON]);
});

test("existing v1 install (row with no categories, never synced): hidden on first admin open", async () => {
  await pool.query("insert into t_shop_install (shop_domain, currency) values ($1, 'INR')", [shop]);
  await call("GET", "/bootstrap");
  assert.deepEqual(writes, [OFF]);
});

test("live shop that was never synced (or synced long ago, or reinstalled) is re-synced on /bootstrap", async () => {
  await pool.query("insert into t_shop_install (shop_domain, currency, categories) values ($1, 'INR', '{gifts}')", [shop]);
  await call("GET", "/bootstrap");
  assert.deepEqual(writes, [ON]);
  await pool.query("update t_shop_install set banner_synced_at = now() - interval '2 days' where shop_domain = $1", [shop]);
  await call("GET", "/bootstrap");
  assert.deepEqual(writes, [ON, ON], "daily heal");
  // Uninstall then reinstall: the metafield may be gone, so write again.
  await db.shopUninstalled(shop);
  await call("GET", "/bootstrap");
  assert.deepEqual(writes, [ON, ON, ON]);
});

test("offers switched on with no category writes enabled:false; with a category, enabled:true", async () => {
  await call("GET", "/bootstrap");
  await call("PUT", "/host/settings", { offersEnabled: false });
  await call("PUT", "/host/settings", { offersEnabled: true });
  assert.deepEqual(writes, [OFF, OFF, OFF], "no category: never on");
  await call("POST", "/onboarding/category", { categories: ["gifts"] });
  assert.equal(writes.at(-1), ON);
  await call("PUT", "/host/settings", { offersEnabled: false });
  assert.equal(writes.at(-1), OFF);
  await call("POST", "/onboarding/category", { categories: ["pets"] });
  assert.equal(writes.at(-1), OFF, "changing categories while off keeps it off");
});

test("category saved but the metafield write fails: 200, banner stays hidden, next /bootstrap fixes it", async () => {
  await call("GET", "/bootstrap");
  failWrites = true;
  const r = await call("POST", "/onboarding/category", { categories: ["gifts"] });
  assert.equal(r.status, 200);
  failWrites = false;
  assert.deepEqual(writes, [OFF]);
  await call("GET", "/bootstrap");
  assert.deepEqual(writes, [OFF, ON]);
});

test("L7: metafield written but the settings save failed: /bootstrap sees the drift and rewrites", async () => {
  await call("GET", "/bootstrap");
  await call("POST", "/onboarding/category", { categories: ["gifts"] });
  // Simulate: the metafield says on, the DB never recorded offers off/on consistently.
  await pool.query("update t_shop_install set banner_synced = false where shop_domain = $1", [shop]);
  await call("GET", "/bootstrap");
  assert.equal(writes.at(-1), ON);
  assert.equal((await q<{ b: boolean }>(pool, "select banner_synced b from t_shop_install where shop_domain = $1", [shop]))[0].b, true);
});

test("M4: GraphQL 401 (stored token revoked) triggers one token exchange and the write succeeds", async () => {
  await call("GET", "/bootstrap");                           // stores shpat_access_1
  await call("POST", "/onboarding/category", { categories: ["gifts"] });
  fake.revoked.add("shpat_access_1");
  const r = await call("PUT", "/host/settings", { offersEnabled: false });
  assert.equal(r.status, 200);
  assert.equal(writes.at(-1), OFF);
  assert.equal(fake.calls.exchange, 2);
  assert.equal((await q<{ n: number }>(pool, "select count(*)::int n from app_private.shop_token where shop_id = $1", [await shopId()]))[0].n, 1);
});

test("L6: a malformed %-escape in a path parameter is a 404, not an uncaught exception", async () => {
  await call("GET", "/bootstrap");
  const r = await call("PUT", "/host/brands/%E0%A4%A", { rule: "block" });
  assert.equal(r.status, 404);
  assert.equal(r.body.error, "not_found");
});

test("L5: a late app/uninstalled triggered before the latest admin open is ignored", async () => {
  await call("GET", "/bootstrap");
  const old = new Date(Date.now() - 3600_000).toISOString();
  assert.equal(await db.shopUninstalled(shop, old), null);
  const s = await q<{ u: boolean }>(pool, "select uninstalled_at is not null u from t_shop_install where shop_domain = $1", [shop]);
  assert.equal(s[0].u, false);
  assert.equal((await q<{ n: number }>(pool, "select count(*)::int n from app_private.shop_token where shop_id = $1", [await shopId()]))[0].n, 1);
  // A real one (after the last open) still works.
  assert.equal(await db.shopUninstalled(shop, new Date(Date.now() + 1000).toISOString()), await shopId());
});

test("R2: a real uninstall is not ignored because an admin request landed just after it (in-flight poll, clock skew)", async () => {
  await call("GET", "/bootstrap");
  await pool.query("update t_shop_install set installed_at = now() - interval '1 day' where shop_domain = $1", [shop]);
  // Uninstall happened 5 s ago, the onboarding poll still updated last_opened_at a moment later.
  await call("GET", "/bootstrap");
  const triggered = new Date(Date.now() - 5000).toISOString();
  assert.equal(await db.shopUninstalled(shop, triggered), await shopId());
  const s = await q<{ u: boolean }>(pool, "select uninstalled_at is not null u from t_shop_install where shop_domain = $1", [shop]);
  assert.equal(s[0].u, true);
  assert.equal((await q<{ n: number }>(pool, "select count(*)::int n from app_private.shop_token where shop_id = $1", [await shopId()]))[0].n, 0);
});

test("R2: an uninstall from before a reinstall is still ignored, even within the 10 minute margin", async () => {
  await call("GET", "/bootstrap");
  await db.shopUninstalled(shop);                            // processed uninstall
  await call("GET", "/bootstrap");                           // reinstall: installed_at = now()
  const triggered = new Date(Date.now() - 60_000).toISOString(); // a second, late delivery of an older uninstall
  assert.equal(await db.shopUninstalled(shop, triggered), null);
  const s = await q<{ u: boolean }>(pool, "select uninstalled_at is not null u from t_shop_install where shop_domain = $1", [shop]);
  assert.equal(s[0].u, false);
});

// Migration 023 (App Store 5.6.3 fallback): manual approval with nothing allowed keeps the banner hidden.
async function approvedBrand(name: string): Promise<number> {
  const r = await q<{ id: string }>(pool,
    `insert into t_partner_brand (store_type, store_identifier, name, website, categories, review_status, tagline)
     values ('shopify', $1, $2, $3, '{pets}', 'approved', 't') returning id`,
    [`${name}-${n}.myshopify.com`, `${name} ${n}`, `https://${name}-${n}.example`]);
  const id = Number(r[0].id);
  await pool.query(`insert into t_partner_deal (brand_id, code, title, valid_till, max_allocations, allocated_count, min_order_amount, code_mode)
                    values ($1, $2, 'Deal', now() + interval '60 days', 1000, 0, 0, 'shared')`, [id, `C${id}`]);
  return id;
}
const banner = async () => (await q<{ s: Record<string, unknown> }>(pool, "select fn_banner_state($1) s", [await shopId()]))[0].s;

test("023: manual approval with no allowed brand hides the banner; the first Allow shows it, removing it hides it", async () => {
  await call("GET", "/bootstrap");
  await pool.query("update t_shop_install set is_dev_store = false where shop_domain = $1", [shop]);
  await call("POST", "/onboarding/category", { categories: ["gifts"] });
  assert.equal(writes.at(-1), ON);
  await call("PUT", "/host/settings", { approvalMode: "manual" });
  assert.equal(writes.at(-1), OFF, "switching to manual with nothing allowed hides the banner at once");
  assert.equal((await banner()).needsApproval, true);
  const brand = await approvedBrand("allowme");
  const r = await call("PUT", `/host/brands/${brand}`, { rule: "allow" });
  assert.equal(r.status, 200);
  assert.equal(writes.at(-1), ON, "first Allow makes the shop live");
  assert.equal((await banner()).needsApproval, false);
  await call("PUT", `/host/brands/${brand}`, { rule: null });
  assert.equal(writes.at(-1), OFF, "removing the last Allow hides it again");
  await call("PUT", "/host/settings", { approvalMode: "auto" });
  assert.equal(writes.at(-1), ON, "back to auto: live again");
});

test("023: a Block rule does not count as approval", async () => {
  await call("GET", "/bootstrap");
  await pool.query("update t_shop_install set is_dev_store = false where shop_domain = $1", [shop]);
  await call("POST", "/onboarding/category", { categories: ["gifts"] });
  await call("PUT", "/host/settings", { approvalMode: "manual" });
  const brand = await approvedBrand("blockme");
  await call("PUT", `/host/brands/${brand}`, { rule: "block" });
  assert.equal(writes.at(-1), OFF);
  assert.equal((await banner()).live, false);
});

test("023: flag merchant_approval_default is seeded off; while on, new hosts start in manual approval", async () => {
  const flag = await q<{ e: boolean }>(pool, "select enabled e from t_feature_flag where key = 'merchant_approval_default'");
  assert.deepEqual(flag, [{ e: false }], "seeded off");
  await call("GET", "/bootstrap");
  assert.equal((await call("GET", "/host/settings")).body.approvalMode, "auto", "flag off: unchanged default");
  await pool.query("update t_feature_flag set enabled = true where key = 'merchant_approval_default'");
  try {
    shop = `banner-flag-${n}.myshopify.com`;
    await call("GET", "/bootstrap");
    assert.equal((await call("GET", "/host/settings")).body.approvalMode, "manual", "flag on: new host starts manual");
    await call("POST", "/onboarding/category", { categories: ["gifts"] });
    assert.equal((await banner()).live, false, "category saved but nothing allowed: still hidden");
    assert.equal(writes.at(-1), OFF);
  } finally {
    await pool.query("update t_feature_flag set enabled = false where key = 'merchant_approval_default'");
  }
});

// WP15 / STAGING.md 4.3: the staging backend adds "env":"staging"; a misconfigured backend writes nothing.
test("staging backend writes env:staging in every metafield value", async () => {
  deps = { ...deps, env: "staging" };
  await call("GET", "/bootstrap");
  await call("POST", "/onboarding/category", { categories: ["beauty_skincare"] });
  await call("PUT", "/host/settings", { offersEnabled: false });
  assert.deepEqual(writes, ['{"enabled":false,"env":"staging"}', '{"enabled":true,"env":"staging"}', '{"enabled":false,"env":"staging"}']);
});

test("misconfigured backend: every metafield write answers 500 misconfigured_env, nothing is written", async () => {
  await call("GET", "/bootstrap");
  await call("POST", "/onboarding/category", { categories: ["beauty_skincare"] });
  assert.deepEqual(writes, [OFF, ON]);
  writes = [];
  deps = { ...deps, env: "misconfigured" };
  let r = await call("PUT", "/host/settings", { offersEnabled: false });
  assert.deepEqual([r.status, r.body.error], [500, "misconfigured_env"]);
  r = await call("PUT", "/host/settings", { offersEnabled: true });
  assert.deepEqual([r.status, r.body.error], [500, "misconfigured_env"]);
  const id = await shopId();
  assert.equal((await q<{ e: boolean }>(pool, "select offers_enabled e from t_host_settings where shop_id = $1", [id]))[0].e, true,
    "turning off failed before saving; turning on was reverted to the previous value");
  await pool.query("update t_shop_install set banner_synced = null where id = $1", [id]);
  r = await call("GET", "/bootstrap");
  assert.deepEqual([r.status, r.body.error], [500, "misconfigured_env"], "a needed sync is never silently skipped");
  assert.deepEqual(writes, []);
  r = await call("GET", "/host/settings");
  assert.equal(r.status, 200, "reads still work");
});
