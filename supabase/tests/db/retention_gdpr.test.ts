// WP7: 12-month purge (old purged, new kept, idempotent), gdpr customers/redact and shop/redact.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { BackendDb } from "../../functions/_shared/db.ts";
import { sha256Hex } from "../../functions/_shared/hmac.ts";
import { TokenService } from "../../functions/_shared/tokens.ts";
import { handleGdpr, shopifyOrderPid } from "../../functions/gdpr/handler.ts";
import { FAKE_SECRET, FakeShopify, idToken, testKey, webhookRequest } from "../lib/fixtures.ts";
import { newPool, pgRpc, q, resetDb } from "../lib/pg.ts";

let pool: pg.Pool;
let db: BackendDb;

before(async () => {
  await resetDb();
  pool = newPool(10);
  db = new BackendDb(pgRpc(pool));
});
after(async () => { await pool?.end(); });

async function purge(): Promise<number> {
  const c = await pool.connect();
  try {
    await c.query("set role service_role");
    return (await c.query("select public.fn_purge_expired_contacts() n")).rows[0].n;
  } finally {
    await c.query("reset role");
    c.release();
  }
}

test("purge nulls contacts older than 12 months, keeps newer, keeps the claim rows, is idempotent", async () => {
  await pool.query(`insert into t_coupon_allocation (deal_id, order_public_id, contact_hash, contact_email, contact_name, consent_given, allocated_at) values
      (1, 'p-old-1', 'h-old-1', 'old1@ex.com', 'Old One', true, now() - interval '13 months'),
      (3, 'p-old-2', 'h-old-2', 'old2@ex.com', null, true, now() - interval '12 months 1 day'),
      (1, 'p-new-1', 'h-new-1', 'new1@ex.com', 'New One', true, now() - interval '11 months 29 days'),
      (3, 'p-new-2', 'h-new-2', 'new2@ex.com', 'New Two', true, now())`);
  await pool.query(`insert into t_webhook_receipt (webhook_id, shop_domain, topic, received_at) values
      ('old-wh', 'a.myshopify.com', 'app/uninstalled', now() - interval '31 days'),
      ('new-wh', 'a.myshopify.com', 'app/uninstalled', now() - interval '29 days')`);
  const total = (await q<{ n: number }>(pool, "select count(*)::int n from t_coupon_allocation"))[0].n;

  assert.equal(await purge(), 2);
  const rows = await q<{ order_public_id: string; contact_email: string | null; contact_name: string | null; contact_hash: string | null }>(pool,
    "select order_public_id, contact_email, contact_name, contact_hash from t_coupon_allocation where order_public_id like 'p-%' order by order_public_id");
  assert.deepEqual(rows, [
    { order_public_id: "p-new-1", contact_email: "new1@ex.com", contact_name: "New One", contact_hash: "h-new-1" },
    { order_public_id: "p-new-2", contact_email: "new2@ex.com", contact_name: "New Two", contact_hash: "h-new-2" },
    { order_public_id: "p-old-1", contact_email: null, contact_name: null, contact_hash: null },
    { order_public_id: "p-old-2", contact_email: null, contact_name: null, contact_hash: null },
  ]);
  assert.equal((await q<{ n: number }>(pool, "select count(*)::int n from t_coupon_allocation"))[0].n, total, "claim rows kept for metrics");
  assert.deepEqual(await q(pool, "select webhook_id from t_webhook_receipt order by 1"), [{ webhook_id: "new-wh" }]);

  // Idempotent: second run changes nothing.
  const snapshot = await q(pool, "select * from t_coupon_allocation order by id");
  assert.equal(await purge(), 0);
  assert.deepEqual(await q(pool, "select * from t_coupon_allocation order by id"), snapshot);
});

test("purge clears old v1 order PII and processed gdpr payloads", async () => {
  await pool.query(`insert into t_partner_order (public_id, order_identifier, brand_id, amount, currency, email, first_name, created_at)
                    values ('po-old', '1', 1, 100, 'INR', 'x@ex.com', 'X', now() - interval '13 months'),
                           ('po-new', '2', 1, 100, 'INR', 'y@ex.com', 'Y', now())`);
  await pool.query(`insert into t_gdpr_request (topic, shop_domain, payload, processed_at)
                    values ('customers/redact', 'a.myshopify.com', '{"customer":{"email":"z@ex.com"}}', now() - interval '91 days')`);
  await purge();
  assert.deepEqual(await q(pool, "select public_id, email, first_name from t_partner_order order by public_id"), [
    { public_id: "po-new", email: "y@ex.com", first_name: "Y" },
    { public_id: "po-old", email: null, first_name: "" },
  ]);
  assert.deepEqual(await q(pool, "select payload from t_gdpr_request"), [{ payload: { redacted: true } }]);
});

test("gdpr: bad HMAC 401 and nothing logged; missing secret 401", async () => {
  const r = await handleGdpr(await webhookRequest({ url: "http://x/gdpr", topic: "shop/redact", body: {}, badHmac: true }), { db, secret: FAKE_SECRET });
  assert.equal(r.status, 401);
  const r2 = await handleGdpr(await webhookRequest({ url: "http://x/gdpr", topic: "shop/redact", body: {} }), { db, secret: undefined });
  assert.equal(r2.status, 401);
  assert.equal((await q(pool, "select * from t_gdpr_request where topic = 'shop/redact'")).length, 0);
});

test("gdpr customers/redact nulls email, name and contact hash (matched by email or hash), this shop only", async () => {
  const email = "buyer@ex.com";
  const hash = await sha256Hex(email);
  const shop = "host-one.myshopify.com";
  const other = "host-two.myshopify.com";
  const pidOrder = shopifyOrderPid("77", shop);
  // Claims link to a shop through host_shop_id or the ingest log (review L1: never another shop's claims).
  await pool.query(`insert into t_order_ingest_log (public_id, store_type, order_identifier, store_identifier, payload) values
      ('p-r1', 'shopify', '1', $1, '{}'), ('p-r2', 'shopify', '2', $1, '{}'), ('p-other', 'shopify', '3', $1, '{}'),
      ($3, 'shopify', '77', $1, '{}'), ('p-shop2', 'shopify', '4', $2, '{}')`, [shop, other, pidOrder]);
  await pool.query(`insert into t_coupon_allocation (deal_id, order_public_id, contact_hash, contact_email, contact_name, consent_given) values
      (1, 'p-r1', $1, $2, 'Buyer', true), (3, 'p-r2', $1, null, null, true), (1, 'p-other', 'other-hash', 'other@ex.com', 'Other', true),
      (3, $3, 'alias-hash', 'alias@ex.com', 'Alias', true), (2, 'p-shop2', $1, $2, 'Buyer', true)`, [hash, email, pidOrder]);
  const r = await handleGdpr(await webhookRequest({
    url: "http://x/gdpr", topic: "customers/redact", shop,
    body: { shop_domain: shop, customer: { id: 1, email: "Buyer@Ex.com " }, orders_to_redact: [77, "x"] },
  }), { db, secret: FAKE_SECRET });
  assert.equal(r.status, 200);
  assert.deepEqual(await q(pool, `select order_public_id, contact_email, contact_name, contact_hash from t_coupon_allocation
                                  where order_public_id in ('p-r1','p-r2','p-other','p-shop2', $1) order by 1`, [pidOrder]), [
    { order_public_id: pidOrder, contact_email: null, contact_name: null, contact_hash: null },          // orders_to_redact
    { order_public_id: "p-other", contact_email: "other@ex.com", contact_name: "Other", contact_hash: "other-hash" },
    { order_public_id: "p-r1", contact_email: null, contact_name: null, contact_hash: null },
    { order_public_id: "p-r2", contact_email: null, contact_name: null, contact_hash: null },
    { order_public_id: "p-shop2", contact_email: email, contact_name: "Buyer", contact_hash: hash },     // other shop kept
  ].sort((a, b) => (a.order_public_id < b.order_public_id ? -1 : 1)));
  const log = await q<{ processed: boolean }>(pool, "select processed_at is not null processed from t_gdpr_request where topic = 'customers/redact' order by id desc limit 1");
  assert.equal(log[0].processed, true);
});

test("gdpr shop/redact leaves no tokens, settings, rules, payout account or host orders for the shop", async () => {
  const shop = "redact-me.myshopify.com";
  const other = "keep-me.myshopify.com";
  const fake = new FakeShopify();
  const svc = new TokenService({ db, key: await testKey(), clientId: "c", clientSecret: "s", fetch: fake.fetch });
  const ids: Record<string, number> = {};
  for (const s of [shop, other]) {
    ids[s] = (await db.sessionUpsert(s)).shopId;
    await svc.getAccessToken(s, ids[s], { idToken: await idToken({ dest: `https://${s}`, iss: `https://${s}/admin` }) });
    await pool.query("update t_shop_install set shop_name = 'Name', categories = '{pets}', onboarding_step = 3 where id = $1", [ids[s]]);
    await pool.query("insert into t_host_brand_rule (shop_id, brand_id, rule) values ($1, 1, 'block')", [ids[s]]);
    await pool.query("insert into t_host_category_block (shop_id, category) values ($1, 'gifts')", [ids[s]]);
    await pool.query(`insert into app_private.payout_account (shop_id, method, details_enc, display_hint, legal_name)
                      values ($1, 'upi', '\\x00', 'upi ****', 'Legal')`, [ids[s]]);
    await pool.query(`insert into t_host_order (shop_id, order_id, order_public_id, total_price, currency, order_created_at)
                      values ($1, 1, $2, 10, 'INR', now())`, [ids[s], `pid-${s}`]);
    await pool.query("insert into t_advertiser_budget (shop_id) values ($1)", [ids[s]]);
    await pool.query(`insert into t_coupon_allocation (deal_id, order_public_id, host_shop_id, contact_hash, contact_email, contact_name, consent_given)
                      values (1, $2, $1, $3, $4, 'N', true)`, [ids[s], `pid-claim-${s}`, `h-${s}`, `c@${s}`]);
    await pool.query(`insert into t_webhook_receipt (webhook_id, shop_domain, topic) values ($1, $2, 'app/uninstalled')`, [`wh-${s}`, s]);
    await pool.query(`insert into t_order_ingest_log (public_id, store_type, order_identifier, store_identifier, payload)
                      values ($1, 'shopify', '9', $2, '{"amount":5}')`, [`ing-${s}`, s]);
  }
  await pool.query(`insert into t_partner_brand (store_type, store_identifier, name, shop_id, categories, is_active)
                    values ('shopify', $1, 'Redact Brand', $2, '{pets}', true)`, [shop, ids[shop]]);

  const r = await handleGdpr(await webhookRequest({ url: "http://x/gdpr", topic: "shop/redact", shop, body: { shop_id: 1, shop_domain: shop } }),
    { db, secret: FAKE_SECRET });
  assert.equal(r.status, 200);

  const id = ids[shop];
  for (const [table, col] of [["app_private.shop_token", "shop_id"], ["app_private.token_lease", "shop_id"], ["app_private.payout_account", "shop_id"],
    ["t_host_settings", "shop_id"], ["t_host_brand_rule", "shop_id"], ["t_host_category_block", "shop_id"], ["t_host_order", "shop_id"],
    ["t_advertiser_budget", "shop_id"]]) {
    assert.equal((await q(pool, `select 1 from ${table} where ${col} = $1`, [id])).length, 0, `${table} still has rows`);
  }
  assert.equal((await q(pool, "select 1 from t_webhook_receipt where shop_domain = $1", [shop])).length, 0);
  assert.deepEqual(await q(pool, "select payload from t_order_ingest_log where store_identifier = $1", [shop]), [{ payload: {} }]);
  assert.deepEqual(await q(pool, "select contact_email, contact_name, contact_hash from t_coupon_allocation where host_shop_id = $1", [id]),
    [{ contact_email: null, contact_name: null, contact_hash: null }]);
  const s = await q<Record<string, unknown>>(pool, "select shop_name, categories, granted_scopes, redacted_at is not null red from t_shop_install where id = $1", [id]);
  assert.deepEqual(s, [{ shop_name: null, categories: [], granted_scopes: "", red: true }]);
  assert.deepEqual(await q(pool, "select is_active from t_partner_brand where shop_id = $1", [id]), [{ is_active: false }]);
  assert.equal((await db.hostStatus(shop)).status, "host_unknown");

  // The other shop is untouched.
  const oid = ids[other];
  assert.equal((await q(pool, "select 1 from app_private.shop_token where shop_id = $1", [oid])).length, 1);
  assert.equal((await q(pool, "select 1 from t_host_settings where shop_id = $1", [oid])).length, 1);
  assert.equal((await q(pool, "select 1 from app_private.payout_account where shop_id = $1", [oid])).length, 1);
  assert.deepEqual(await q(pool, "select contact_email from t_coupon_allocation where host_shop_id = $1", [oid]), [{ contact_email: `c@${other}` }]);

  // Redact again (Shopify may resend): still fine.
  const again = await handleGdpr(await webhookRequest({ url: "http://x/gdpr", topic: "shop/redact", shop, body: {} }), { db, secret: FAKE_SECRET });
  assert.equal(again.status, 200);
});

test("gdpr customers/data_request is logged and marked processed", async () => {
  const r = await handleGdpr(await webhookRequest({ url: "http://x/gdpr", topic: "customers/data_request", body: { customer: { id: 5 } } }), { db, secret: FAKE_SECRET });
  assert.equal(r.status, 200);
  const rows = await q<{ p: boolean }>(pool, "select processed_at is not null p from t_gdpr_request where topic = 'customers/data_request'");
  assert.deepEqual(rows, [{ p: true }]);
});
