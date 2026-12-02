// WP10: order webhooks end to end through the real webhooks handler (HMAC on raw bytes, receipt dedupe, scrub),
// host order verification, redemption matching, refunds and cancellations, token attribution, reconcile job.
// Local Postgres only; Shopify is the recorded-fixture fake.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { BackendDb } from "../../functions/_shared/db.ts";
import { publicId } from "../../functions/_shared/orders.ts";
import { ShopifyClient } from "../../functions/_shared/shopify.ts";
import { handleWebhook } from "../../functions/webhooks/handler.ts";
import { handleJobs } from "../../functions/jobs/handler.ts";
import { runReconcile } from "../../functions/jobs/reconcile.ts";
import { FAKE_SECRET, webhookRequest } from "../lib/fixtures.ts";
import { FakeAdmin, fixture } from "../lib/fake_admin.ts";
import { newPool, pgRpc, q, resetDb } from "../lib/pg.ts";
import { brand, shop, uniqueDeal } from "../lib/wp9_fixtures.ts";

const HOST = "wh-host.myshopify.com";
const ADV = "wh-adv.myshopify.com";
const OTHER = "wh-other-adv.myshopify.com";
let pool: pg.Pool;
let db: BackendDb;
let rpc: ReturnType<typeof pgRpc>;
let hostId: number, advId: number, otherId: number, dealId: number, otherDeal: number;
let seq = 9_000_000_000;

const deps = () => ({ db, secret: FAKE_SECRET });
const send = async (topic: string, body: unknown, shopDomain: string, id = crypto.randomUUID()) => {
  const res = await handleWebhook(await webhookRequest({ topic, body, shop: shopDomain, id }), deps());
  assert.equal(res.status, 200);
  return { id, res };
};
const orderBody = (o: Record<string, unknown>) => ({
  ...fixture("webhook_orders_create"), id: o.id, admin_graphql_api_id: `gid://shopify/Order/${o.id}`,
  created_at: new Date().toISOString(), discount_codes: [], landing_site: "/", ...o,
});

/** A claimed unique code: allocation on HOST for pid, code issued by ADV. Returns the code text. */
async function claimedCode(deal = dealId, adv = advId, tag = String(++seq)): Promise<{ code: string; pid: string; allocId: number }> {
  const code = `SPTEST${tag}`.slice(0, 18);
  const pid = publicId("shopify", tag, HOST);
  await pool.query(`insert into t_order_ingest_log (public_id, store_type, order_identifier, store_identifier, payload)
                    values ($1, 'shopify', $2, $3, '{}')`, [pid, tag, HOST]);
  await pool.query(`insert into t_issued_code (deal_id, advertiser_shop_id, code, status) values ($1, $2, $3, 'available')`, [deal, adv, code]);
  const r = await rpc("fn_claim_offer_core", { p_deal_id: deal, p_pid: pid, p_host_shop_id: hostId, p_contact_hash: `h${tag}`,
    p_email: `b${tag}@ex.com`, p_name: "" }) as { status: string; code: string }[];
  assert.equal(r[0].status, "ok");
  const [a] = await q<{ id: number }>(pool, "select id from t_coupon_allocation where order_public_id = $1", [pid]);
  return { code: r[0].code, pid, allocId: Number(a.id) };
}

const redemption = async (orderId: number) =>
  (await q<Record<string, any>>(pool, "select * from t_redemption where order_id = $1", [orderId]));
const attributed = async (orderId: number) =>
  (await q<Record<string, any>>(pool, "select * from t_attributed_order where order_id = $1", [orderId]));

before(async () => {
  await resetDb();
  pool = newPool(20);
  rpc = pgRpc(pool);
  db = new BackendDb(rpc);
  await pool.query(`do $$ begin perform cron.unschedule(jobname) from cron.job where jobname like 'shoperks_%'; end $$`);
  hostId = await shop(pool, HOST, "read_orders");
  advId = await shop(pool, ADV);
  otherId = await shop(pool, OTHER);
  dealId = await uniqueDeal(pool, await brand(pool, advId, "WhAdv", ADV));
  otherDeal = await uniqueDeal(pool, await brand(pool, otherId, "WhOther", OTHER));
});
after(async () => { await pool?.end(); });

// ------------------------------------------------------------------------------------------------ HMAC, dedupe, scrub
test("orders/create with a bad HMAC is refused before anything is stored or processed", async () => {
  const res = await handleWebhook(await webhookRequest({ topic: "orders/create", body: orderBody({ id: 1 }), shop: HOST, id: "bad-1", badHmac: true }), deps());
  assert.equal(res.status, 401);
  assert.equal((await q(pool, "select 1 from t_webhook_receipt where webhook_id = 'bad-1'")).length, 0);
  assert.equal((await q(pool, "select 1 from t_host_order where order_id = 1")).length, 0);
});

test("stored receipt holds no landing_site string, no referring_site and no customer data", async () => {
  const { id } = await send("orders/create", orderBody({ id: ++seq, landing_site: "/?utm_source=x&email=a%40b.c&sp=0123456789abcdef" }), HOST);
  const [r] = await q<{ body: Record<string, unknown>; t: string }>(pool, "select body, body::text t from t_webhook_receipt where webhook_id = $1", [id]);
  assert.deepEqual(r.body.landing_site, { sp: "0123456789abcdef" });
  for (const bad of ["utm_source", "a%40b", "referring_site", "buyer@example.com", "customer", "shipping_address"]) {
    assert.ok(!r.t.includes(bad), `receipt contains ${bad}`);
  }
});

test("host side: orders/create stores the host order and marks the claim verified; redelivery is a duplicate", async () => {
  const { pid, allocId } = await claimedCode();
  const orderId = Number(Buffer.from(pid.replaceAll("-", "+").replaceAll("_", "/"), "base64").toString().split(":")[1]);
  const body = orderBody({ id: orderId, total_price: "800.00" });
  const { id } = await send("orders/create", body, HOST);
  const [h] = await q<Record<string, any>>(pool, "select * from t_host_order where shop_id = $1 and order_id = $2", [hostId, orderId]);
  assert.equal(h.order_public_id, pid);
  assert.equal(Number(h.total_price), 800);
  const [a] = await q<Record<string, any>>(pool, "select verified_at from t_coupon_allocation where id = $1", [allocId]);
  assert.ok(a.verified_at);
  const again = await handleWebhook(await webhookRequest({ topic: "orders/create", body, shop: HOST, id }), deps());
  assert.deepEqual(await again.json(), { ok: true, duplicate: true });
});

// ------------------------------------------------------------------------------------------------ redemption matching
test("advertiser order with a claimed code (any case, spaces): one confirmed redemption tied to claim and host", async () => {
  const { code, allocId } = await claimedCode();
  const oid = ++seq;
  await send("orders/create", orderBody({ id: oid, total_price: "1499.00", financial_status: "paid",
    discount_codes: [{ code: `  ${code.toLowerCase()} `, amount: "150.00", type: "percentage" }] }), ADV);
  const [r] = await redemption(oid);
  assert.equal(r.status, "confirmed");
  assert.equal(Number(r.allocation_id), allocId);
  assert.equal(Number(r.host_shop_id), hostId);
  assert.equal(Number(r.discount_amount), 150);
  const [ic] = await q<Record<string, any>>(pool, "select status from t_issued_code where code = $1", [code]);
  assert.equal(ic.status, "redeemed");
  const [a] = await q<Record<string, any>>(pool, "select status from t_coupon_allocation where id = $1", [allocId]);
  assert.equal(a.status, "redeemed");
  const ev = await q(pool, "select 1 from t_event_log where event_type = 'redemption' and deal_id = $1", [dealId]);
  assert.equal(ev.length, 1);
  // code-only attribution (no token in the landing URL)
  const [t] = await attributed(oid);
  assert.equal(t.matched_by, "code");
  assert.equal(t.status, "confirmed");
});

test("out of order and duplicates: orders/paid before orders/create, each delivered twice, give ONE row; pending never undoes paid", async () => {
  const { code } = await claimedCode();
  const oid = ++seq;
  const dc = [{ code, amount: "100.00" }];
  const paidId = crypto.randomUUID();
  await send("orders/paid", orderBody({ id: oid, financial_status: "paid", discount_codes: dc }), ADV, paidId);
  await send("orders/paid", orderBody({ id: oid, financial_status: "paid", discount_codes: dc }), ADV, paidId);
  await send("orders/create", orderBody({ id: oid, financial_status: "pending", discount_codes: dc }), ADV);
  await send("orders/create", orderBody({ id: oid, financial_status: "pending", discount_codes: dc }), ADV);
  const rows = await redemption(oid);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "confirmed");
  const ev = await q(pool, "select 1 from t_event_log e join t_issued_code ic on ic.allocation_id is not null where e.event_type = 'redemption' and ic.code = $1 and e.order_public_id = (select a.order_public_id from t_coupon_allocation a where a.id = ic.allocation_id)", [code]);
  assert.equal(ev.length, 1, "one redemption event");
});

test("pending order: redemption pending until orders/paid confirms it", async () => {
  const { code } = await claimedCode();
  const oid = ++seq;
  await send("orders/create", orderBody({ id: oid, financial_status: "pending", discount_codes: [{ code, amount: "10" }] }), ADV);
  assert.equal((await redemption(oid))[0].status, "pending");
  await send("orders/paid", orderBody({ id: oid, financial_status: "paid", discount_codes: [{ code, amount: "10" }] }), ADV);
  const [r] = await redemption(oid);
  assert.equal(r.status, "confirmed");
  assert.ok(r.confirmed_at);
});

test("edge cases: other advertiser's code, non-Shoperks code, code reused on a second order, unclaimed (leaked) code", async () => {
  const mine = await claimedCode();
  const theirs = await claimedCode(otherDeal, otherId);
  const o1 = ++seq;
  await send("orders/create", orderBody({ id: o1, discount_codes: [{ code: theirs.code, amount: "5" }, { code: "WELCOME10", amount: "5" }] }), ADV);
  assert.equal((await redemption(o1)).length, 0, "a code issued by another shop is never matched on this shop");
  const o2 = ++seq, o3 = ++seq;
  await send("orders/create", orderBody({ id: o2, discount_codes: [{ code: mine.code, amount: "5" }] }), ADV);
  await send("orders/create", orderBody({ id: o3, discount_codes: [{ code: mine.code, amount: "5" }] }), ADV);
  assert.equal((await redemption(o2)).length, 1);
  assert.equal((await redemption(o3)).length, 0, "single-use code redeems once");
  await pool.query(`insert into t_issued_code (deal_id, advertiser_shop_id, code, status) values ($1, $2, 'SPLEAKED01', 'available')`, [dealId, advId]);
  const o4 = ++seq;
  await send("orders/create", orderBody({ id: o4, discount_codes: [{ code: "SPLEAKED01", amount: "5" }] }), ADV);
  const [r] = await redemption(o4);
  assert.equal(r.allocation_id, null, "recorded with no claim (flag for review)");
  assert.equal((await attributed(o4)).length, 0, "no serve, so no attribution");
});

test("cancellation reverses (and a later orders/paid does not undo it)", async () => {
  const { code, allocId } = await claimedCode();
  const oid = ++seq;
  const dc = [{ code, amount: "50" }];
  await send("orders/create", orderBody({ id: oid, financial_status: "paid", discount_codes: dc }), ADV);
  await send("orders/cancelled", orderBody({ id: oid, financial_status: "voided", cancelled_at: new Date().toISOString(), discount_codes: dc }), ADV);
  await send("orders/paid", orderBody({ id: oid, financial_status: "paid", discount_codes: dc }), ADV);
  const [r] = await redemption(oid);
  assert.equal(r.status, "reversed");
  assert.equal(r.reverse_reason, "cancelled");
  const [a] = await q<Record<string, any>>(pool, "select status from t_coupon_allocation where id = $1", [allocId]);
  assert.equal(a.status, "reversed");
  assert.equal((await attributed(oid))[0].status, "reversed");
});

test("partial refund records the amount only; the refund redelivered counts once; full refund reverses", async () => {
  const { code } = await claimedCode();
  const oid = ++seq;
  await send("orders/create", orderBody({ id: oid, total_price: "1000.00", financial_status: "paid", discount_codes: [{ code, amount: "100" }] }), ADV);
  const refund = (id: number, amount: string) => ({ ...fixture("webhook_refunds_create"), id, order_id: oid,
    transactions: [{ amount, kind: "refund", status: "success", currency: "INR" }, { amount: "999", kind: "refund", status: "failure" }] });
  const wid = crypto.randomUUID();
  await send("refunds/create", refund(71, "300.00"), ADV, wid);
  await send("refunds/create", refund(71, "300.00"), ADV);       // same refund, new delivery id (e.g. replay)
  let [r] = await redemption(oid);
  assert.equal(r.status, "confirmed");
  assert.equal(Number(r.refunded_amount), 300);
  assert.equal(Number((await attributed(oid))[0].refunded_amount), 300);
  await send("refunds/create", refund(72, "700.00"), ADV);
  [r] = await redemption(oid);
  assert.equal(r.status, "reversed");
  assert.equal(r.reverse_reason, "refunded_full");
  assert.equal((await attributed(oid))[0].status, "reversed");
});

test("refund arriving before orders/create is applied when the order arrives", async () => {
  const { code } = await claimedCode();
  const oid = ++seq;
  await send("refunds/create", { id: 81, order_id: oid, created_at: new Date().toISOString(),
    transactions: [{ amount: "500.00", kind: "refund", status: "success" }] }, ADV);
  await send("orders/create", orderBody({ id: oid, total_price: "500.00", financial_status: "paid", discount_codes: [{ code, amount: "5" }] }), ADV);
  const [r] = await redemption(oid);
  assert.equal(r.status, "reversed");
  assert.equal(r.reverse_reason, "refunded_full");
});

// ------------------------------------------------------------------------------------------------ token attribution
async function serve(deal: number, arm = "coupon"): Promise<{ pid: string; token: string }> {
  const pid = `serve-${++seq}`;
  const rows = await rpc("fn_record_serves_v2", { p_pid: pid, p_host_shop_id: hostId, p_deal_ids: [deal], p_arms: [arm] }) as { ref_token: string }[];
  return { pid, token: rows[0].ref_token };
}

test("token only (link arm): one attributed order, matched_by token, no redemption", async () => {
  const s = await serve(dealId, "link");
  assert.match(s.token, /^[0-9a-f]{16}$/);
  const oid = ++seq;
  await send("orders/create", orderBody({ id: oid, total_price: "2000.00", landing_site: `/collections/all?sp=${s.token}&utm_source=x` }), ADV);
  const rows = await attributed(oid);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].matched_by, "token");
  assert.equal(rows[0].arm, "link");
  assert.equal(rows[0].serve_pid, s.pid);
  assert.equal(rows[0].status, "confirmed");
  assert.equal((await redemption(oid)).length, 0);
});

test("token in an auto-apply redirect plus the same deal's code: matched_by token_and_code; replay keeps one row", async () => {
  const { code, pid } = await claimedCode();
  const tok = ((await rpc("fn_record_serves_v2", { p_pid: pid, p_host_shop_id: hostId, p_deal_ids: [dealId], p_arms: null })) as { ref_token: string }[])[0].ref_token;
  const oid = ++seq;
  const body = orderBody({ id: oid, landing_site: `/discount/${code}?redirect=%2F%3Fsp%3D${tok}`, discount_codes: [{ code, amount: "9" }] });
  await send("orders/create", body, ADV);
  await send("orders/paid", body, ADV);
  const rows = await attributed(oid);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].matched_by, "token_and_code");
  assert.equal(rows[0].serve_pid, pid);
});

test("a token from another brand's deal, or outside the 30-day window, is not attributed", async () => {
  const s = await serve(otherDeal);
  const oid = ++seq;
  await send("orders/create", orderBody({ id: oid, landing_site: `/?sp=${s.token}` }), ADV);
  assert.equal((await attributed(oid)).length, 0, "token of OTHER's deal used on ADV's store");
  const old = await serve(dealId);
  await pool.query("update t_offer_serve set served_at = now() - interval '31 days' where ref_token = $1", [old.token]);
  const oid2 = ++seq;
  await send("orders/create", orderBody({ id: oid2, landing_site: `/?sp=${old.token}` }), ADV);
  assert.equal((await attributed(oid2)).length, 0);
});

test("webhook_retry reprocesses a failed order receipt from its scrubbed body (token kept)", async () => {
  const s = await serve(dealId);
  const oid = ++seq;
  const failing = new BackendDb(async (fn, args) => { if (fn === "fn_order_apply") throw new Error("db blip"); return rpc(fn, args); });
  const res = await handleWebhook(await webhookRequest({ topic: "orders/create", body: orderBody({ id: oid, landing_site: `/?sp=${s.token}` }), shop: ADV, id: "wh-retry-order" }),
    { db: failing, secret: FAKE_SECRET });
  assert.equal(res.status, 200);
  assert.equal((await q<Record<string, any>>(pool, "select status from t_webhook_receipt where webhook_id = 'wh-retry-order'"))[0].status, "failed");
  await pool.query("update t_webhook_receipt set received_at = now() - interval '10 minutes' where webhook_id = 'wh-retry-order'");
  const r = await handleJobs(new Request("http://x/functions/v1/jobs/webhook_retry", { method: "POST", headers: { "x-jobs-secret": "j" } }),
    { db, jobsSecret: "j", tokens: async () => { throw new Error("unused"); } });
  assert.equal(r.status, 200);
  assert.equal((await attributed(oid))[0]?.matched_by, "token");
});

test("unknown or uninstalled shop: order receipts are ignored", async () => {
  const { id } = await send("orders/create", orderBody({ id: ++seq }), "nobody.myshopify.com");
  assert.equal((await q<Record<string, any>>(pool, "select status from t_webhook_receipt where webhook_id = $1", [id]))[0].status, "ignored");
});

// ------------------------------------------------------------------------------------------------ reconcile
test("reconcile catches a dropped webhook: redemption, host verification and refunds (each refund once)", async () => {
  const fakeAdv = new FakeAdmin(ADV);
  const fakeHost = new FakeAdmin(HOST);
  const { code, pid, allocId } = await claimedCode();
  const hostOrderId = Buffer.from(pid.replaceAll("-", "+").replaceAll("_", "/"), "base64").toString().split(":")[1];
  fakeHost.addOrder({ id: hostOrderId, total: "700.00", updatedAt: new Date().toISOString() });
  const advOrder = String(++seq);
  fakeAdv.addOrder({ id: advOrder, total: "1200.00", discountCodes: [code], updatedAt: new Date().toISOString(),
    refunds: [{ id: "91", amount: "200.00", createdAt: new Date().toISOString() }] });
  const clientFor = async (s: string) => {
    const f = s === ADV ? fakeAdv : s === HOST ? fakeHost : null;
    return f ? new ShopifyClient(s, f.token, { fetch: f.fetch, sleep: f.sleep }) : null;
  };
  const s1 = await runReconcile({ rpc, client: clientFor });
  assert.ok(Number(s1.orders) >= 2, JSON.stringify(s1));
  const [r] = await redemption(Number(advOrder));
  assert.equal(r.status, "confirmed");
  assert.equal(Number(r.refunded_amount), 200);
  const [a] = await q<Record<string, any>>(pool, "select verified_at from t_coupon_allocation where id = $1", [allocId]);
  assert.ok(a.verified_at, "host claim verified by reconcile");
  // Second run: same data, nothing doubles; cursor moved.
  await runReconcile({ rpc, client: clientFor });
  assert.equal(Number((await redemption(Number(advOrder)))[0].refunded_amount), 200);
  const st = await q(pool, "select 1 from t_reconcile_state where shop_id = $1 and last_error is null", [advId]);
  assert.equal(st.length, 1);
  const since = fakeAdv.calls.filter((c) => c.op === "ShoperksReconcile").map((c) => String(c.variables.q));
  assert.ok(since.every((x) => /^updated_at:>='\d{4}-/.test(x)));
});

test("reconcile only reads shops with read_orders and something outstanding; lease prevents overlap", async () => {
  const shops = (await rpc("fn_reconcile_shops", { p_limit: 50 }) as { shop_domain: string }[]).map((s) => s.shop_domain);
  assert.ok(!shops.includes("nobody.myshopify.com"));
  const noRead = await shop(pool, "noread.myshopify.com", "write_discounts");
  assert.equal(await rpc("fn_shop_has_scope", { p_shop_id: noRead, p_scope: "read_orders" }), false);
  assert.equal(await rpc("fn_shop_has_scope", { p_shop_id: advId, p_scope: "read_orders" }), true);
  await pool.query(`insert into t_job_lease values ('reconcile_orders', now() + interval '1 minute', 'x')
                    on conflict (name) do update set locked_until = excluded.locked_until`);
  assert.deepEqual(await runReconcile({ rpc, client: async () => null }), { skipped: "lease_held" });
  await pool.query("delete from t_job_lease");
});
