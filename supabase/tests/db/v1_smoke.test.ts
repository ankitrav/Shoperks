// WP1: the v1 `api` function (live, version 5) keeps working on the migrated schema.
// PostgREST is not available locally, so each v1 endpoint's DB statements are replayed as the SQL
// that supabase-js/PostgREST issues for them (see supabase/functions/api/index.ts), as service_role.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { newPool, resetDb } from "../lib/pg.ts";

let pool: pg.Pool;
let c: pg.PoolClient;
before(async () => {
  await resetDb();
  pool = newPool();
  c = await pool.connect();
  await c.query("set role service_role");
});
after(async () => { c?.release(); await pool?.end(); });

const pid = Buffer.from("shopify:5001:host-one.myshopify.com").toString("base64url");

test("v1 /ingest and /px statements", async () => {
  // performIngest
  await c.query(`insert into t_order_ingest_log (public_id, store_type, order_identifier, store_identifier, payload)
                 values ($1, 'shopify', '5001', 'host-one.myshopify.com', $2) on conflict (public_id) do nothing`,
    [pid, JSON.stringify({ amount: 1500, currency: "INR" })]);
  await c.query(`insert into t_shop_install (shop_domain) values ('host-one.myshopify.com') on conflict (shop_domain) do nothing`);
  await c.query(`insert into t_shop_install (shop_domain) values ('brand-new.myshopify.com') on conflict (shop_domain) do nothing`);
  const brand = await c.query(`select id from t_partner_brand where store_type = 'shopify' and store_identifier = 'host-one.myshopify.com'`);
  assert.equal(brand.rowCount, 0);
  // px impression
  await c.query(`insert into t_event_log (event_type, brand_id, order_public_id) values ('impression', null, $1)`, [pid]);
  const n = await c.query(`select count(*)::int n from t_event_log where order_public_id = $1`, [pid]);
  assert.equal(n.rows[0].n, 1);
});

test("v1 ingest from a brand's own store writes t_partner_order", async () => {
  const bpid = Buffer.from("shopify:7:shoperks-demo-beauty.myshopify.com").toString("base64url");
  await c.query(`insert into t_partner_order (public_id, order_identifier, brand_id, amount, currency, coupon_code)
                 values ($1, '7', 2, 999, 'INR', null) on conflict (public_id) do nothing`, [bpid]);
  await c.query(`update t_order_ingest_log set status = 'processed' where public_id = $1`, [bpid]);
});

test("v1 /offers query returns the live demo deals", async () => {
  const r = await c.query(`
    select d.id, d.title, d.description, d.image, d.category, d.min_order_amount, d.valid_till, d.allocated_count,
           d.max_allocations, d.brand_id, b.id bid, b.name, b.tagline, b.logo, b.website, b.is_active, b.category bcat
      from t_partner_deal d join t_partner_brand b on b.id = d.brand_id
     where d.is_active = true and b.is_active = true and d.end_time > now() and d.valid_till > now()
     limit 50`);
  assert.equal(r.rowCount, 3);
});

test("v1 /claim via fn_allocate_coupon: ok, idempotent, then one-per-order blocks a second deal", async () => {
  const one = await c.query(`select * from fn_allocate_coupon(1, $1, 'hash-a', 'a@example.com', 'A')`, [pid]);
  assert.equal(one.rows[0].status, "ok");
  assert.equal(one.rows[0].code, "AUREA15");
  const again = await c.query(`select * from fn_allocate_coupon(1, $1, 'hash-a', 'a@example.com', 'A')`, [pid]);
  assert.equal(again.rows[0].status, "ok");
  // Documented behaviour change (SCOPE 5): a second claim on the same order for another deal now
  // violates uq_alloc_one_per_order, which the v1 api turns into a 500. U1 api must use fn_claim_offer.
  await assert.rejects(c.query(`select * from fn_allocate_coupon(3, $1, 'hash-b', 'b@example.com', 'B')`, [pid]), /uq_alloc_one_per_order/);
  // Claims without a pid ('' in v1) are not limited by the index.
  const nopid1 = await c.query(`select * from fn_allocate_coupon(3, '', 'hash-c', 'c@example.com', 'C')`);
  const nopid2 = await c.query(`select * from fn_allocate_coupon(2, '', 'hash-c', 'c@example.com', 'C')`);
  assert.equal(nopid1.rows[0].status, "ok");
  assert.equal(nopid2.rows[0].status, "ok");
});

test("v1 /track insert and click update", async () => {
  await c.query(`insert into t_event_log (event_type, brand_id, deal_id, order_public_id, metadata) values ('portal_view', null, null, $1, '{}')`, [pid]);
  await c.query(`update t_partner_order set is_clicked = true, updated_at = now() where public_id = $1`, [pid]);
});

test("v1 gdpr function statements still valid", async () => {
  await c.query(`insert into t_gdpr_request (topic, shop_domain, payload) values ('shop/redact', 'x.myshopify.com', '{}')`);
  await c.query(`update t_coupon_allocation set contact_email = null, contact_name = null where contact_email = 'a@example.com'`);
  await c.query(`update t_shop_install set redacted_at = now() where shop_domain = 'x.myshopify.com'`);
  await c.query(`update t_gdpr_request set processed_at = now() where topic = 'shop/redact' and shop_domain = 'x.myshopify.com' and processed_at is null`);
});
