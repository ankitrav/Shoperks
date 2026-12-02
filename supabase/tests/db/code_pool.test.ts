// WP9: weekly discount cohorts and unique code pools (migration 015 + jobs/code_pool.ts) against a fake Shopify
// Admin API built from recorded fixtures. Local Postgres only; never calls Shopify.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { runCodePoolRefill } from "../../functions/jobs/code_pool.ts";
import { handleJobs } from "../../functions/jobs/handler.ts";
import { BackendDb } from "../../functions/_shared/db.ts";
import { ShopifyClient } from "../../functions/_shared/shopify.ts";
import { FakeAdmin } from "../lib/fake_admin.ts";
import { newPool, pgRpc, q, resetDb } from "../lib/pg.ts";
import { age, brand, shop, uniqueDeal } from "../lib/wp9_fixtures.ts";

const ADV = "glow-adv.myshopify.com";
let pool: pg.Pool;
let rpc: ReturnType<typeof pgRpc>;
let advId: number;
let brandId: number;
let fake: FakeAdmin;

const deps = (over: Record<string, unknown> = {}) => ({
  rpc,
  client: async (s: string) => (s === ADV ? new ShopifyClient(s, fake.token, { fetch: fake.fetch, sleep: fake.sleep, now: fake.now }) : null),
  ...over,
});

async function claim(dealId: number, pid: string, hash = pid) {
  const r = await rpc("fn_claim_offer_core", { p_deal_id: dealId, p_pid: pid, p_host_shop_id: null, p_contact_hash: hash,
    p_email: `${hash}@ex.com`, p_name: "" }) as { status: string; code: string; valid_till: Date }[];
  return r[0];
}

const counts = async (dealId: number) => (await q<Record<string, number>>(pool, `
  select count(*) filter (where status = 'available')::int available, count(*) filter (where status = 'assigned')::int assigned,
         count(*) filter (where status = 'void')::int void, count(*) filter (where status = 'pending_import')::int pending,
         count(*) filter (where status = 'failed')::int failed
    from t_issued_code where deal_id = $1`, [dealId]))[0];

before(async () => {
  await resetDb();
  pool = newPool(20);
  rpc = pgRpc(pool);
  await pool.query(`do $$ begin perform cron.unschedule(jobname) from cron.job where jobname like 'shoperks_%'; end $$`);
  advId = await shop(pool, ADV);
  brandId = await brand(pool, advId, "Glow", ADV);
  fake = new FakeAdmin(ADV);
});
after(async () => { await pool?.end(); });

let dealId: number;

test("run 1: opens cohort 1, creates ONE Shopify discount (endsAt = serve_until + validity_days), queues a refill", async () => {
  dealId = await uniqueDeal(pool, brandId, { prefix: "GLOW", minSubtotal: 999 });
  const s = await runCodePoolRefill(deps());
  assert.equal(s.opened, 1);
  assert.equal(s.discountsCreated, 1);
  assert.equal(s.batches, 1);
  assert.equal(s.codesRequested, 99, "watermark 100 minus the discount's first code");
  const [c] = await q<Record<string, any>>(pool, "select * from t_discount_cohort where deal_id = $1", [dealId]);
  assert.equal(c.cohort_no, 1);
  assert.equal(c.status, "live");
  const days = (a: Date, b: Date) => (a.getTime() - b.getTime()) / 86_400_000;
  assert.ok(Math.abs(days(c.serve_until, c.serve_from) - 7) < 1e-6, "cohort is 7 days");
  assert.ok(Math.abs(days(c.code_expires_at, c.serve_until) - 21) < 1e-6, "codes expire 21 days after the window (lead default)");
  assert.equal(fake.discounts.size, 1);
  const d = [...fake.discounts.values()][0];
  assert.equal(d.gid, c.shopify_discount_gid);
  assert.equal(d.input.endsAt, new Date(c.code_expires_at).toISOString());
  assert.equal(d.input.usageLimit, 1);
  assert.deepEqual(d.input.minimumRequirement, { subtotal: { greaterThanOrEqualToSubtotal: "999.00" } });
  assert.match(String(d.input.code), /^GLOW-SP/);
  assert.deepEqual(await counts(dealId), { available: 1, assigned: 0, void: 0, pending: 99, failed: 0 });
});

test("run 2: polls the bulk creation; codes become available with their Shopify ids; no second cohort yet", async () => {
  const s = await runCodePoolRefill(deps());
  assert.equal(s.imported, 99);
  assert.equal(s.opened, 0);
  assert.deepEqual(await counts(dealId), { available: 100, assigned: 0, void: 0, pending: 0, failed: 0 });
  const missing = await q(pool, "select 1 from t_issued_code where deal_id = $1 and shopify_code_gid is null", [dealId]);
  assert.equal(missing.length, 0);
  assert.equal(fake.codeCount(), 100);
  const dup = await q(pool, "select code_norm from t_issued_code group by 1 having count(*) > 1");
  assert.equal(dup.length, 0);
});

let code1: string;
let exp1: number;
test("claim in cohort 1: a code of the current cohort, expiry = cohort expiry >= now + validity_days", async () => {
  const r = await claim(dealId, "pid-c1");
  assert.equal(r.status, "ok");
  code1 = r.code;
  exp1 = new Date(r.valid_till).getTime();
  const [a] = await q<Record<string, any>>(pool, "select expires_at, allocated_at from t_coupon_allocation where order_public_id = 'pid-c1'");
  assert.equal(new Date(a.expires_at).getTime(), exp1);
  assert.ok(exp1 >= new Date(a.allocated_at).getTime() + 21 * 86_400_000);
  const reveal = await rpc("fn_claim_reveal", { p_pid: "pid-c1", p_contact_hash: "pid-c1" }) as { valid_till: Date }[];
  assert.equal(new Date(reveal[0].valid_till).getTime(), exp1, "reveal shows the buyer's own expiry");
});

test("24 h before cohort 1 ends: cohort 2 opens back to back (no gap, no overlap) and gets its own discount and codes", async () => {
  await age(pool, dealId, 6.5 * 86_400);
  const s = await runCodePoolRefill(deps());
  assert.equal(s.opened, 1);
  assert.equal(s.discountsCreated, 1);
  const cs = await q<Record<string, any>>(pool, "select * from t_discount_cohort where deal_id = $1 order by cohort_no", [dealId]);
  assert.equal(cs.length, 2);
  assert.equal(new Date(cs[1].serve_from).getTime(), new Date(cs[0].serve_until).getTime());
  assert.equal(fake.discounts.size, 2);
  await runCodePoolRefill(deps());                       // poll cohort 2's import
  const c2 = await q<{ n: number }>(pool, "select count(*)::int n from t_issued_code where cohort_id = $1 and status = 'available'", [cs[1].id]);
  assert.equal(c2[0].n, 100);
  // Still inside cohort 1: claims draw from cohort 1 only.
  const r = await claim(dealId, "pid-c1b");
  const [ic] = await q<{ cohort_id: number }>(pool, "select cohort_id from t_issued_code where code = $1", [r.code]);
  assert.equal(Number(ic.cohort_id), Number(cs[0].id));
});

test("after the boundary: claims get cohort 2 codes with a later expiry; the job voids cohort 1's unassigned codes and deletes them on Shopify by id", async () => {
  await age(pool, dealId, 0.5 * 86_400 + 60);           // cohort 1 ended a minute ago
  const r = await claim(dealId, "pid-c2");
  assert.equal(r.status, "ok");
  assert.notEqual(r.code, code1);
  const exp2 = new Date(r.valid_till).getTime();
  assert.ok(exp2 > exp1 - 86_400_000 * 7 + 1, "different expiry");
  const [a] = await q<Record<string, any>>(pool, "select allocated_at from t_coupon_allocation where order_public_id = 'pid-c2'");
  assert.ok(exp2 >= new Date(a.allocated_at).getTime() + 21 * 86_400_000);
  const [ic] = await q<Record<string, any>>(pool, "select c.cohort_no from t_issued_code ic join t_discount_cohort c on c.id = ic.cohort_id where ic.code = $1", [r.code]);
  assert.equal(ic.cohort_no, 2);

  const before = fake.codeCount();
  const [{ n: unassigned }] = await q<{ n: number }>(pool, `select count(*)::int n from t_issued_code ic join t_discount_cohort c on c.id = ic.cohort_id
                                                              where c.deal_id = $1 and c.cohort_no = 1 and ic.status = 'available'`, [dealId]);
  assert.ok(unassigned >= 98, "cohort 1 still holds its unused codes (topped up before the boundary)");
  const s = await runCodePoolRefill(deps());
  assert.equal(s.closed, 1);
  assert.equal(s.voided, unassigned, "every unassigned code of cohort 1");
  assert.equal(s.deleted, unassigned);
  assert.equal(fake.codeCount(), before - unassigned + Number(s.codesRequested), "deleted on Shopify (plus this run's top-up of cohort 2)");
  const deletedIds = new Set(fake.deletes.flatMap((d) => d.ids));
  const assigned = await q<{ shopify_code_gid: string }>(pool, "select shopify_code_gid from t_issued_code where status = 'assigned'");
  assert.ok(assigned.every((x) => !deletedIds.has(x.shopify_code_gid)), "codes given to buyers are never deleted");
  const [c1] = await q<Record<string, any>>(pool, "select status from t_discount_cohort where deal_id = $1 and cohort_no = 1", [dealId]);
  assert.equal(c1.status, "closed");
  // Idempotent: nothing left to delete.
  assert.equal((await runCodePoolRefill(deps())).deleted, 0);
});

test("a void code is never handed out, and an old cohort's code is not issued even before the job voids it", async () => {
  const v = await q<{ n: number }>(pool, `select count(*)::int n from t_coupon_allocation a join t_issued_code ic on ic.id = a.issued_code_id
                                           where ic.status = 'void'`);
  assert.equal(v[0].n, 0);
  // Make a fresh stale cohort with available codes and no tick: the claim must skip them.
  const d2 = await uniqueDeal(pool, brandId, { title: "stale" });
  const [c] = await q<{ id: number }>(pool, `insert into t_discount_cohort (deal_id, cohort_no, serve_from, serve_until, code_expires_at, status, shopify_discount_gid)
     values ($1, 1, now() - interval '8 days', now() - interval '1 day', now() + interval '20 days', 'live', 'gid://shopify/DiscountCodeNode/9') returning id`, [d2]);
  await pool.query(`insert into t_issued_code (deal_id, advertiser_shop_id, code, status, cohort_id) values ($1, $2, 'SPSTALE001', 'available', $3)`, [d2, advId, c.id]);
  const r = await claim(d2, "pid-stale");
  assert.equal(r.status, "sold_out");
  await pool.query("update t_partner_deal set status = 'ended' where id = $1", [d2]);
});

test("lease: a second concurrent run is skipped", async () => {
  await pool.query(`insert into t_job_lease (name, locked_until, holder) values ('code_pool_refill', now() + interval '5 minutes', 'other')
                    on conflict (name) do update set locked_until = excluded.locked_until, holder = 'other'`);
  assert.deepEqual(await runCodePoolRefill(deps()), { skipped: "lease_held" });
  await pool.query("delete from t_job_lease");
  // Two runs at once: exactly one does the work.
  const d3 = await uniqueDeal(pool, brandId, { title: "parallel" });
  const [a, b] = await Promise.all([runCodePoolRefill(deps()), runCodePoolRefill(deps())]);
  assert.equal([a, b].filter((x) => x.skipped === "lease_held").length, 1);
  const cs = await q(pool, "select 1 from t_discount_cohort where deal_id = $1", [d3]);
  assert.equal(cs.length, 1);
});

test("lost answer on discount create: the next run finds the discount by its first code (no duplicate discount)", async () => {
  const d4 = await uniqueDeal(pool, brandId, { title: "lost" });
  const n0 = fake.discounts.size;
  fake.failNext("ShoperksCohortDiscount", "lost");
  const s1 = await runCodePoolRefill(deps());
  assert.ok(Number(s1.errors) >= 1);
  const [c] = await q<Record<string, any>>(pool, "select * from t_discount_cohort where deal_id = $1", [d4]);
  assert.equal(c.status, "creating");
  assert.ok(c.initial_code);
  assert.equal(fake.discounts.size, n0 + 1, "Shopify did create it");
  const s2 = await runCodePoolRefill(deps());
  assert.equal(s2.recovered, 1);
  assert.equal(fake.discounts.size, n0 + 1, "no second discount");
  const [c2] = await q<Record<string, any>>(pool, "select * from t_discount_cohort where deal_id = $1", [d4]);
  assert.equal(c2.status, "live");
  const [ic] = await q<Record<string, any>>(pool, "select status, shopify_code_gid from t_issued_code where code = $1", [c.initial_code]);
  assert.equal(ic.status, "available");
  assert.ok(ic.shopify_code_gid);
});

test("lost answer on bulk add: codes Shopify created are recovered by listing the discount; nothing is issued twice", async () => {
  const d5 = await uniqueDeal(pool, brandId, { title: "lostbulk" });
  await runCodePoolRefill(deps());          // cohort + discount + first batch
  await runCodePoolRefill(deps());          // poll
  await pool.query("update t_issued_code set status = 'assigned' where deal_id = $1 and status = 'available' and id in (select id from t_issued_code where deal_id = $1 order by id limit 60)", [d5]);
  fake.failNext("ShoperksBulkAdd", "lost");
  const s = await runCodePoolRefill(deps());
  assert.ok(Number(s.errors) >= 1);
  const c = await counts(d5);
  assert.equal(c.pending, 0);
  assert.equal(c.failed, 0, "every code Shopify created is available");
  assert.equal(c.available, 100);
  const nogid = await q(pool, "select 1 from t_issued_code where deal_id = $1 and status = 'available' and shopify_code_gid is null", [d5]);
  assert.equal(nogid.length, 0);
});

test("bulk add refused (user error) marks the batch failed; failed codes are never issued", async () => {
  const d6 = await uniqueDeal(pool, brandId, { title: "refused" });
  await runCodePoolRefill(deps());          // creates discount, batch 1 queued
  await runCodePoolRefill(deps());          // poll
  await pool.query("update t_issued_code set status = 'assigned' where deal_id = $1 and status = 'available'", [d6]);
  const cohort = (await q<Record<string, any>>(pool, "select shopify_discount_gid from t_discount_cohort where deal_id = $1", [d6]))[0];
  fake.discounts.delete(cohort.shopify_discount_gid);   // merchant deleted it: "Discount does not exist"
  await runCodePoolRefill(deps());
  const c = await counts(d6);
  assert.equal(c.available, 0);
  assert.ok(c.failed > 0);
  assert.equal((await claim(d6, "pid-refused")).status, "sold_out");
  const [st] = await q<Record<string, any>>(pool, "select status from t_discount_cohort where deal_id = $1 and cohort_no = 1", [d6]);
  assert.equal(st.status, "void", "a cohort whose discount is gone is retired");
  await runCodePoolRefill(deps());                         // opens a replacement cohort with a new discount
  await runCodePoolRefill(deps());
  assert.equal((await claim(d6, "pid-refused-2")).status, "ok");
});

test("throttling during the job: THROTTLED answers are retried and the run completes", async () => {
  const d7 = await uniqueDeal(pool, brandId, { title: "throttle" });
  fake.failNext("ShoperksCohortDiscount", "throttle");
  fake.failNext("ShoperksBulkAdd", "throttle");
  const s = await runCodePoolRefill(deps());
  assert.equal(s.errors, 0);
  assert.equal((await q(pool, "select 1 from t_discount_cohort where deal_id = $1 and status = 'live'", [d7])).length, 1);
});

test("no write_discounts token: nothing is created and nothing is marked live", async () => {
  const otherShop = await shop(pool, "noscope-adv.myshopify.com", "read_orders");
  const b = await brand(pool, otherShop, "NoScope", "noscope-adv.myshopify.com");
  const d8 = await uniqueDeal(pool, b, { title: "noscope" });
  const s = await runCodePoolRefill(deps());
  assert.ok(Number(s.noClient) >= 1);
  const [c] = await q<Record<string, any>>(pool, "select status, shopify_discount_gid from t_discount_cohort where deal_id = $1", [d8]);
  assert.equal(c.status, "creating");
  assert.equal(c.shopify_discount_gid, null);
  await pool.query("update t_partner_deal set status = 'ended' where id = $1", [d8]);
});

test("refill size follows demand: max(watermark, 3 x claims_24h x 7/7), capped by claims left", async () => {
  const d9 = await uniqueDeal(pool, brandId, { title: "demand", maxAllocations: 300, watermark: 100 });
  await runCodePoolRefill(deps());
  await runCodePoolRefill(deps());
  const [c] = await q<{ id: number }>(pool, "select id from t_discount_cohort where deal_id = $1", [d9]);
  for (let i = 0; i < 60; i++) {
    const r = await claim(d9, `pid-demand-${i}`);
    assert.equal(r.status, "ok");
  }
  const plan = (await rpc("fn_cohort_refill_plan", { p_max_per_cohort: 1000, p_limit: 50 }) as Record<string, any>[])
    .find((p) => Number(p.cohort_id) === Number(c.id))!;
  assert.equal(plan.stock, 40);
  assert.equal(plan.need, 140, "target 3 x 60 = 180, minus 40 in stock");
  await pool.query("update t_partner_deal set allocated_count = 250 where id = $1", [d9]);
  const plan2 = (await rpc("fn_cohort_refill_plan", { p_max_per_cohort: 1000, p_limit: 50 }) as Record<string, any>[])
    .find((p) => Number(p.cohort_id) === Number(c.id))!;
  assert.equal(plan2.need, 10, "300 max - 250 claimed - 40 in stock");
});

test("ended deal: tick closes every open cohort, voids its unassigned codes and they are deleted on Shopify", async () => {
  const d10 = await uniqueDeal(pool, brandId, { title: "ending" });
  await runCodePoolRefill(deps());
  await runCodePoolRefill(deps());
  await claim(d10, "pid-ending");
  await pool.query("update t_partner_deal set status = 'ended' where id = $1", [d10]);
  await runCodePoolRefill(deps());
  const c = await counts(d10);
  assert.deepEqual(c, { available: 0, assigned: 1, void: 99, pending: 0, failed: 0 });
  const left = await q(pool, "select 1 from t_issued_code where deal_id = $1 and status = 'void' and shopify_deleted_at is null", [d10]);
  assert.equal(left.length, 0);
  assert.equal((await q(pool, "select 1 from t_discount_cohort where deal_id = $1 and status = 'live'", [d10])).length, 0);
});

test("jobs function routes code_pool_refill and reconcile_orders (secret required)", async () => {
  const db = new BackendDb(rpc);
  const tokens = async () => ({ getAccessToken: async () => ({ accessToken: fake.token, scopes: "write_discounts,read_orders", expiresAt: new Date() }) });
  const jd = { db, jobsSecret: "s3", tokens, fetch: fake.fetch, sleep: fake.sleep } as unknown as Parameters<typeof handleJobs>[1];
  const req = (name: string) => new Request(`http://x/functions/v1/jobs/${name}`, { method: "POST", headers: { "x-jobs-secret": "s3" } });
  const r = await handleJobs(req("code_pool_refill"), jd);
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.job, "code_pool_refill");
  assert.equal(body.errors, 0);
  const r2 = await handleJobs(req("reconcile_orders"), jd);
  assert.equal(r2.status, 200);
  assert.equal((await handleJobs(new Request("http://x/functions/v1/jobs/code_pool_refill", { method: "POST" }), jd)).status, 401);
});

test("review U2 L2: a code a retried import reports as taken is issued only if it is on this cohort's own discount", async () => {
  const d = await uniqueDeal(pool, brandId, { title: "owner check" });
  await runCodePoolRefill(deps());
  await runCodePoolRefill(deps());
  const [coh] = await q<{ id: number; shopify_discount_gid: string }>(pool,
    "select id, shopify_discount_gid from t_discount_cohort where deal_id = $1 and status = 'live'", [d]);
  const [job] = await rpc("fn_code_import_create", { p_cohort_id: coh.id, p_codes: ["SPOWNMINE01", "SPOWNTHEIRS1"] }) as { job_id: number }[];
  await rpc("fn_code_import_started", { p_job_id: job.job_id, p_bulk_gid: "gid://shopify/DiscountRedeemCodeBulkCreation/a" });
  await rpc("fn_code_import_started", { p_job_id: job.job_id, p_bulk_gid: "gid://shopify/DiscountRedeemCodeBulkCreation/b" });
  await rpc("fn_code_import_finish", { p_job_id: job.job_id, p_results: JSON.stringify([
    { code: "SPOWNMINE01", gid: null, error: "Code has already been taken" },
    { code: "SPOWNTHEIRS1", gid: null, error: "must be unique. Please try a different code." }]) });
  // On the store: MINE was created by our first attempt (this cohort's discount); THEIRS belongs to another discount.
  const fakeAny = fake as unknown as { discounts: Map<string, { gid: string; input: unknown; codes: Map<string, string>; deleted: Set<string> }> };
  fakeAny.discounts.get(coh.shopify_discount_gid)!.codes.set("SPOWNMINE01", "gid://shopify/DiscountRedeemCode/88001");
  fakeAny.discounts.set("gid://shopify/DiscountCodeNode/99999", { gid: "gid://shopify/DiscountCodeNode/99999", input: {},
    codes: new Map([["SPOWNTHEIRS1", "gid://shopify/DiscountRedeemCode/88002"]]), deleted: new Set() });
  const before = await q<{ code: string; status: string }>(pool, "select code, status from t_issued_code where code like 'SPOWN%' order by code");
  assert.deepEqual(before.map((r) => r.status), ["pending_import", "pending_import"], "never available before the check");
  const s = await runCodePoolRefill(deps());
  assert.equal(s.ownerChecked, 2);
  const rows = await q<{ code: string; status: string; shopify_code_gid: string | null }>(pool,
    "select code, status, shopify_code_gid from t_issued_code where code like 'SPOWN%' order by code");
  assert.deepEqual(rows, [
    { code: "SPOWNMINE01", status: "available", shopify_code_gid: "gid://shopify/DiscountRedeemCode/88001" },
    { code: "SPOWNTHEIRS1", status: "failed", shopify_code_gid: null },
  ]);
});
