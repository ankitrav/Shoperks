// WP11 (Update 2): GET /api/admin/metrics?role=advertiser through the real admin handler. Real local DB, fake ID
// tokens, fake Shopify. 403 advertiser_not_enabled until Publish offers is on; then 200 with the advertiser's own
// numbers and nothing that names a host store. Exact numbers per metric: api/test/advertiser_metrics.db.test.mjs.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { BackendDb } from "../../functions/_shared/db.ts";
import { TokenService } from "../../functions/_shared/tokens.ts";
import { type AdminDeps, handleAdmin } from "../../functions/admin/handler.ts";
import { FAKE_API_KEY, FAKE_SECRET, FakeShopify, idToken, SHOP, testKey } from "../lib/fixtures.ts";
import { newPool, pgRpc, q, resetDb } from "../lib/pg.ts";

let pool: pg.Pool;
let deps: AdminDeps;
let shopId: number;

before(async () => {
  await resetDb({ seed: false });
  pool = newPool(5);
  const db = new BackendDb(pgRpc(pool));
  const fake = new FakeShopify();
  const fetch = async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (url.includes("/graphql.json") && String(body.query).includes("metafieldsSet")) {
      return Response.json({ data: { metafieldsSet: { metafields: [], userErrors: [] } } });
    }
    return fake.fetch(url, init);
  };
  const svc = new TokenService({ db, key: await testKey(), clientId: FAKE_API_KEY, clientSecret: FAKE_SECRET, fetch });
  deps = { db, tokens: async () => svc, apiKey: FAKE_API_KEY, apiSecret: FAKE_SECRET, fetch };
  assert.equal((await call("GET", "/bootstrap")).status, 200);
  shopId = Number((await q<{ id: string }>(pool, "select id from t_shop_install where shop_domain = $1", [SHOP]))[0].id);
});
after(async () => { await pool?.end(); });

async function call(method: string, path: string) {
  const r = await handleAdmin(new Request(`http://x/functions/v1/admin${path}`, {
    method, headers: { Authorization: `Bearer ${await idToken()}` },
  }), deps);
  const t = await r.text();
  return { status: r.status, body: t ? JSON.parse(t) : null };
}

const today = new Date().toISOString().slice(0, 10);

test("role=advertiser is 403 advertiser_not_enabled before Publish offers is on", async () => {
  const r = await call("GET", "/metrics?role=advertiser");
  assert.deepEqual([r.status, r.body.error], [403, "advertiser_not_enabled"]);
});

test("enabled advertiser: 200 with its own numbers, by offer and by host category, no host names or domains", async () => {
  await pool.query("update t_shop_install set is_advertiser = true, advertiser_enabled_at = now() where id = $1", [shopId]);
  const brand = Number((await q<{ id: string }>(pool, `insert into t_partner_brand (store_type, store_identifier, name, website,
      categories, shop_id, review_status) values ('shopify', $1, 'Pahadi', 'https://pahadi.example', '{fashion_apparel}', $2, 'approved')
      returning id`, [SHOP, shopId]))[0].id);
  const deal = Number((await q<{ id: string }>(pool, `insert into t_partner_deal (brand_id, code, title, valid_till)
      values ($1, 'P10', 'Pahadi 10%', now() + interval '30 days') returning id`, [brand]))[0].id);
  for (const [i, d] of ["a-secret.myshopify.com", "b-secret.myshopify.com"].entries()) {
    const host = Number((await q<{ id: string }>(pool, `insert into t_shop_install (shop_domain, categories) values ($1, '{pets}')
        returning id`, [d]))[0].id);
    await pool.query(`insert into t_offer_serve (order_public_id, deal_id, host_shop_id, position) values ($1, $2, $3, 1)`,
      [`p${i}`, deal, host]);
  }
  await pool.query("select fn_refresh_daily_metrics(current_date - 1, current_date + 1)");
  for (const groupBy of ["day", "deal", "host_category"]) {
    const r = await call("GET", `/metrics?role=advertiser&groupBy=${groupBy}&from=${today}&to=${today}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.totals.serves, 2);
    assert.equal(r.body.totals.impressions, null);
    assert.doesNotMatch(JSON.stringify(r.body), /secret|myshopify/);
  }
  const byCat = await call("GET", `/metrics?role=advertiser&groupBy=host_category&from=${today}&to=${today}`);
  assert.deepEqual(byCat.body.rows.map((r: { key: string; label: string }) => [r.key, r.label]), [["_other", "Other stores"]]);
  const one = await call("GET", `/metrics?role=advertiser&dealId=${deal}&from=${today}&to=${today}`);
  assert.equal(one.body.dealId, String(deal));
  assert.equal((await call("GET", "/metrics?role=host&groupBy=host_category")).status, 400);
});
