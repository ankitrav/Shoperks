// WP4 + WP6 admin endpoints (builder D): /categories, /onboarding/*, /host/settings (+ metafield),
// /host/brands (+ reason codes), /host/brands/:id, /metrics. Real local DB, fake ID tokens, fake Shopify.
// Includes the rule-consistency check: /host/brands.visible == brands /offers returns for a test order.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { BackendDb } from "../../functions/_shared/db.ts";
import { TokenService } from "../../functions/_shared/tokens.ts";
import { type AdminDeps, handleAdmin } from "../../functions/admin/handler.ts";
import { handleIngest, handleOffers } from "../../functions/api/lib/handlers.ts";
import { FAKE_API_KEY, FAKE_SECRET, FakeShopify, idToken, SHOP, testKey } from "../lib/fixtures.ts";
import { newPool, pgRpc, q, resetDb } from "../lib/pg.ts";

let pool: pg.Pool;
let deps: AdminDeps;
let fake: FakeShopify;
let shopId: number;
const metafieldCalls: { ownerId: string; namespace: string; key: string; type: string; value: string }[] = [];
let metafieldFails = false;
const B: Record<string, number> = {};

before(async () => {
  await resetDb({ seed: false });
  pool = newPool(10);
  const db = new BackendDb(pgRpc(pool));
  fake = new FakeShopify();
  const fetch = async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (url.includes("/graphql.json") && String(body.query).includes("metafieldsSet")) {
      metafieldCalls.push(...body.variables.metafields);
      return Response.json({ data: { metafieldsSet: { metafields: [], userErrors: metafieldFails ? [{ message: "nope" }] : [] } } });
    }
    return fake.fetch(url, init);
  };
  const svc = new TokenService({ db, key: await testKey(), clientId: FAKE_API_KEY, clientSecret: FAKE_SECRET, fetch });
  deps = { db, tokens: async () => svc, apiKey: FAKE_API_KEY, apiSecret: FAKE_SECRET, fetch };
  assert.equal((await call("GET", "/bootstrap")).status, 200); // creates the shop + profile
  shopId = Number((await q<{ id: string }>(pool, "select id from t_shop_install where shop_domain = $1", [SHOP]))[0].id);
  await pool.query("update t_shop_install set is_dev_store = false where id = $1", [shopId]);

  const brand = async (name: string, o: { categories?: string[]; shopId?: number | null; demo?: boolean; review?: string; store?: string } = {}) => {
    const r = await q<{ id: string }>(pool,
      `insert into t_partner_brand (store_type, store_identifier, name, website, categories, shop_id, is_demo, review_status, tagline)
       values ('shopify', $1, $2, $3, $4, $5, $6, $7, $8) returning id`,
      [o.store ?? `${name.toLowerCase()}.myshopify.com`, name, `https://${name.toLowerCase()}.example`, o.categories ?? [],
       o.shopId ?? null, o.demo ?? false, o.review ?? "approved", `${name} tagline`]);
    return (B[name] = Number(r[0].id));
  };
  const deal = async (brandId: number, o: { maxAllocations?: number; allocated?: number; currency?: string | null } = {}) => {
    await pool.query(
      `insert into t_partner_deal (brand_id, code, title, valid_till, max_allocations, allocated_count, min_order_amount, currency, code_mode)
       values ($1, $2, $3, now() + interval '60 days', $4, $5, 0, $6, 'shared')`,
      [brandId, `C${brandId}`, `Deal ${brandId}`, o.maxAllocations ?? 1000, o.allocated ?? 0, o.currency ?? null]);
  };
  await deal(await brand("Alpha", { categories: ["fashion_apparel"] }));
  await deal(await brand("Beta", { categories: ["beauty_skincare"] }));
  await deal(await brand("Gamma", { categories: ["beauty_makeup", "gifts"] }));
  await deal(await brand("Delta", { categories: [] }));
  await deal(await brand("Demo", { categories: ["pets"], demo: true }));
  await deal(await brand("Pending", { categories: ["pets"], review: "pending" }));
  await deal(await brand("Mine", { categories: ["pets"], shopId }));
  await deal(await brand("Soldout", { categories: ["pets"] }), { maxAllocations: 5, allocated: 5 });
  await deal(await brand("Dollar", { categories: ["electronics"] }), { currency: "USD" });
});
after(async () => { await pool?.end(); });

async function call(method: string, path: string, body?: unknown) {
  const r = await handleAdmin(new Request(`http://x/functions/v1/admin${path}`, {
    method,
    headers: { Authorization: `Bearer ${await idToken()}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), deps);
  return { status: r.status, body: await r.json(), headers: r.headers };
}
const brands = async () => (await call("GET", "/host/brands?filter=all")).body as { brandId: string; name: string; visible: boolean; reason?: string; rule: string | null; sameCategory: boolean }[];
const byName = async () => Object.fromEntries((await brands()).map((b) => [b.name, b]));
const apiRpc = () => pgRpc(pool) as (fn: string, a: Record<string, unknown>) => Promise<unknown>;
let orderSeq = 5000;
async function offerBrandIds(): Promise<{ ids: string[]; reason?: string }> {
  const ing = await handleIngest(apiRpc(), { storeType: "shopify", shopDomain: SHOP, orderIdentifier: String(++orderSeq), currency: "INR" });
  const r = await handleOffers(apiRpc(), new URLSearchParams({ pid: (ing.body as { pid: string }).pid }));
  const b = r.body as { offers: { brand: { id: number } }[]; reason?: string };
  return { ids: b.offers.map((o) => String(o.brand.id)).sort(), reason: b.reason };
}
async function assertConsistent(label: string) {
  const list = await brands();
  const visible = list.filter((b) => b.visible).map((b) => b.brandId).sort();
  const settings = (await call("GET", "/host/settings")).body;
  const o = await offerBrandIds();
  if (!settings.offersEnabled) assert.deepEqual(o.ids, [], label);
  else assert.deepEqual(o.ids, visible, `${label}: dashboard visible == /offers brands`);
  return o;
}

test("GET /categories: 27 codes with labels, cacheable", async () => {
  const r = await call("GET", "/categories");
  assert.equal(r.status, 200);
  assert.equal(r.body.length, 27);
  assert.deepEqual(r.body[0], { code: "fashion_apparel", label: "Clothing" });
  assert.match(r.headers.get("Cache-Control") ?? "", /max-age=86400/);
});

test("host with no category: every brand hidden (host_no_category) and /offers says host_no_category", async () => {
  const list = await brands();
  assert.ok(list.length > 0);
  assert.ok(list.every((b) => !b.visible && b.reason === "host_no_category"));
  assert.equal((await assertConsistent("no category")).reason, "host_no_category");
});

test("POST /onboarding/category: validation, step 2, never moves backwards", async () => {
  for (const bad of [[], ["a", "b", "c", "d"].map(() => "pets").concat("gifts"), ["not_a_code"], "pets", [1]]) {
    const r = await call("POST", "/onboarding/category", { categories: bad });
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.equal(r.body.error, "invalid_categories");
  }
  assert.deepEqual((await call("POST", "/onboarding/category", { categories: ["beauty_skincare"] })).body, { ok: true, step: 2 });
  assert.equal((await call("GET", "/bootstrap")).body.onboarding.step, 2);
  assert.deepEqual((await call("POST", "/onboarding/complete")).body, { ok: true, step: 3 });
  // Settings later changes categories: still step 3.
  assert.deepEqual((await call("POST", "/onboarding/category", { categories: ["beauty_skincare", "haircare"] })).body, { ok: true, step: 3 });
  assert.deepEqual((await call("POST", "/onboarding/category", { categories: ["beauty_skincare"] })).body, { ok: true, step: 3 });
  const boot = (await call("GET", "/bootstrap")).body;
  assert.equal(boot.onboarding.step, 3);
  assert.deepEqual(boot.shop.categories, ["beauty_skincare"]);
});

test("GET/PUT /host/settings: defaults, partial update, validation, shopGid never returned", async () => {
  const g = await call("GET", "/host/settings");
  assert.deepEqual(g.body, { offersEnabled: true, allowSameCategory: false, approvalMode: "auto", maxOffers: 5, blockedCategories: [] });
  const p = await call("PUT", "/host/settings", { maxOffers: 3, blockedCategories: ["toys_games", "pets", "pets"] });
  assert.deepEqual(p.body, { offersEnabled: true, allowSameCategory: false, approvalMode: "auto", maxOffers: 3, blockedCategories: ["pets", "toys_games"] });
  assert.deepEqual((await call("PUT", "/host/settings", { blockedCategories: ["toys_games"] })).body.blockedCategories, ["toys_games"]);
  for (const [bad, code] of [[{ maxOffers: 6 }, "invalid_max_offers"], [{ maxOffers: 0 }, "invalid_max_offers"], [{ maxOffers: 2.5 }, "invalid_max_offers"],
    [{ approvalMode: "x" }, "invalid_approval_mode"], [{ offersEnabled: "no" }, "invalid_offers_enabled"],
    [{ blockedCategories: ["nope_code"] }, "invalid_categories"], [{ shop: "evil.myshopify.com" }, "invalid_field"]] as const) {
    const r = await call("PUT", "/host/settings", bad);
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.equal(r.body.error, code);
  }
  const writes = metafieldCalls.length;
  await call("PUT", "/host/settings", { maxOffers: 5, blockedCategories: [] });
  assert.equal(metafieldCalls.length, writes, "no metafield write unless offersEnabled is in the body");
});

test("PUT offersEnabled writes the $app:shoperks/config metafield (also when unchanged, review L7)", async () => {
  metafieldCalls.length = 0;
  const off = await call("PUT", "/host/settings", { offersEnabled: false });
  assert.equal(off.body.offersEnabled, false);
  assert.deepEqual(metafieldCalls, [{ ownerId: "gid://shopify/Shop/1", namespace: "$app:shoperks", key: "config", type: "json", value: '{"enabled":false}' }]);
  await call("PUT", "/host/settings", { offersEnabled: false });
  assert.equal(metafieldCalls.length, 2, "unchanged value is written again, so a past drift heals");
  assert.equal((await assertConsistent("offers off")).reason, "host_disabled");
  await call("PUT", "/host/settings", { offersEnabled: true });
  assert.equal(metafieldCalls.at(-1)!.value, '{"enabled":true}', "category saved + offers on = live");
});

test("metafield failure: 502 and nothing saved (UI reverts its optimistic toggle)", async () => {
  metafieldFails = true;
  const r = await call("PUT", "/host/settings", { offersEnabled: false, maxOffers: 2 });
  metafieldFails = false;
  assert.equal(r.status, 502);
  assert.equal(r.body.error, "metafield_failed");
  const s = (await call("GET", "/host/settings")).body;
  assert.equal(s.offersEnabled, true);
  assert.equal(s.maxOffers, 5);
});

test("turning offers ON with a failing metafield: saved first, then reverted (502), banner never shows while off", async () => {
  await call("PUT", "/host/settings", { offersEnabled: false });
  metafieldFails = true;
  const r = await call("PUT", "/host/settings", { offersEnabled: true, maxOffers: 3 });
  metafieldFails = false;
  assert.equal(r.status, 502);
  const s = (await call("GET", "/host/settings")).body;
  assert.equal(s.offersEnabled, false, "reverted");
  assert.equal(s.maxOffers, 5, "the whole patch is reverted");
  const back = await call("PUT", "/host/settings", { offersEnabled: true });
  assert.equal(back.status, 200);
  assert.equal(metafieldCalls.at(-1)!.value, '{"enabled":true}');
});

test("GET /host/brands: listable brands only, UI reason codes, consistent with /offers", async () => {
  const m = await byName();
  assert.deepEqual(Object.keys(m).sort(), ["Alpha", "Beta", "Delta", "Dollar", "Gamma", "Soldout"],
    "demo (real store), pending and own brand are never listed");
  assert.equal(m.Alpha.visible, true);
  assert.equal(m.Gamma.visible, true);
  assert.deepEqual([m.Beta.visible, m.Beta.reason, m.Beta.sameCategory], [false, "same_category", true]);
  assert.deepEqual([m.Delta.visible, m.Delta.reason], [false, "no_category"]);
  assert.deepEqual([m.Soldout.visible, m.Soldout.reason], [false, "no_live_offer"]);
  assert.deepEqual([m.Dollar.visible, m.Dollar.reason], [false, "currency_mismatch"]);
  assert.equal(typeof m.Alpha.brandId, "string");
  assert.deepEqual(Object.keys(m.Alpha).sort(), ["brandId", "categories", "logo", "name", "rule", "sameCategory", "tagline", "visible"]);
  await assertConsistent("defaults");
});

test("dev store also lists demo brands (and /offers serves them)", async () => {
  await pool.query("update t_shop_install set is_dev_store = true where id = $1", [shopId]);
  assert.equal((await byName()).Demo.visible, true);
  await assertConsistent("dev store");
  await pool.query("update t_shop_install set is_dev_store = false where id = $1", [shopId]);
});

test("PUT /host/brands/:id block, unblock (null), allow; 404 for unlisted brands; filters", async () => {
  const g = String(B.Gamma);
  let r = await call("PUT", `/host/brands/${g}`, { rule: "block" });
  assert.deepEqual(r.body, { brandId: g, rule: "block", visible: false, reason: "blocked" });
  assert.deepEqual((await call("GET", "/host/brands?filter=blocked")).body.map((b: { name: string }) => b.name), ["Gamma"]);
  await assertConsistent("Gamma blocked");
  r = await call("PUT", `/host/brands/${g}`, { rule: null });
  assert.deepEqual(r.body, { brandId: g, rule: null, visible: true });
  await assertConsistent("Gamma unblocked");
  for (const id of [B.Pending, B.Mine, B.Demo, 999999]) assert.equal((await call("PUT", `/host/brands/${id}`, { rule: "block" })).status, 404);
  assert.equal((await call("PUT", `/host/brands/${g}`, { rule: "maybe" })).status, 400);
  assert.equal((await call("PUT", `/host/brands/abc`, { rule: "block" })).status, 404);
  assert.equal((await call("GET", "/host/brands?filter=nope")).status, 400);
  assert.deepEqual((await call("GET", "/host/brands?filter=same_category")).body.map((b: { name: string }) => b.name), ["Beta"]);
});

test("a blocked brand whose deals all ended stays listed so it can be unblocked", async () => {
  await call("PUT", `/host/brands/${B.Alpha}`, { rule: "block" });
  await pool.query("update t_partner_deal set status = 'ended' where brand_id = $1", [B.Alpha]);
  const m = await byName();
  assert.deepEqual([m.Alpha.visible, m.Alpha.reason, m.Alpha.rule], [false, "blocked", "block"]);
  await call("PUT", `/host/brands/${B.Alpha}`, { rule: null });
  assert.equal((await byName()).Alpha, undefined, "no rule and no live deal: not listed");
  await pool.query("update t_partner_deal set status = 'live' where brand_id = $1", [B.Alpha]);
});

test("rule consistency across every host control (SCOPE 7.1 cases 1 to 5 as the merchant sees them)", async () => {
  await call("PUT", "/host/settings", { allowSameCategory: true });
  let m = await byName();
  assert.equal(m.Beta.visible, true, "same category allowed");
  await assertConsistent("allow same category");
  await call("PUT", "/host/settings", { allowSameCategory: false, blockedCategories: ["gifts"] });
  assert.equal((await byName()).Gamma.reason, "category_blocked");
  await assertConsistent("gifts hidden");
  await call("PUT", "/host/settings", { blockedCategories: [], approvalMode: "manual" });
  m = await byName();
  assert.ok(["Alpha", "Gamma"].every((n) => m[n].reason === "needs_ok"));
  await call("PUT", `/host/brands/${B.Gamma}`, { rule: "allow" });
  m = await byName();
  assert.deepEqual([m.Gamma.visible, m.Gamma.rule], [true, "allow"]);
  assert.deepEqual((await assertConsistent("manual mode")).ids, [String(B.Gamma)]);
  await call("PUT", "/host/settings", { approvalMode: "auto" });
  await call("PUT", `/host/brands/${B.Gamma}`, { rule: null });
  await assertConsistent("back to defaults");
});

test("GET /metrics: host only in U1, brand rows carry label, range validation", async () => {
  await pool.query(`insert into t_daily_metrics (day, host_shop_id, brand_id, deal_id, impressions, clicks, serves, claims)
                    values ((now() at time zone 'utc')::date, $1, 0, 0, 10, 4, 0, 0),
                           ((now() at time zone 'utc')::date, $1, $2, (select id from t_partner_deal where brand_id = $2), 0, 0, 6, 3)`,
                   [shopId, B.Gamma]);
  const day = await call("GET", "/metrics?role=host&groupBy=day");
  assert.equal(day.status, 200);
  assert.equal(day.body.tz, "UTC");
  assert.equal(day.body.rows.length, 30);
  assert.deepEqual([day.body.totals.impressions, day.body.totals.clicks, day.body.totals.claims], [10, 4, 3]);
  const br = await call("GET", "/metrics?role=host&groupBy=brand");
  assert.deepEqual(br.body.rows.map((r: { key: string; label: string; claims: number }) => [r.key, r.label, r.claims]), [[String(B.Gamma), "Gamma", 3]]);
  assert.equal((await call("GET", "/metrics?role=advertiser")).status, 403);
  assert.equal((await call("GET", "/metrics?from=2026-01-01&to=2025-01-01")).status, 400);
});
