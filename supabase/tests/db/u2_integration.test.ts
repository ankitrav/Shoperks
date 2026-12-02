// Update 2 integration (wave 2): contracts between WP8 (advertiser offers), WP9 (cohorts and the code pool job)
// and WP10 (orders, attribution). Real local DB with every migration 001..019, fake Shopify from recorded
// fixtures. Nothing here talks to Shopify or Supabase.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { runCodePoolRefill } from "../../functions/jobs/code_pool.ts";
import { ShopifyClient } from "../../functions/_shared/shopify.ts";
import { FakeAdmin } from "../lib/fake_admin.ts";
import { newPool, pgRpc, q, resetDb, SUPABASE_DIR } from "../lib/pg.ts";
import { brand, shop } from "../lib/wp9_fixtures.ts";

const ADV = "integ-adv.myshopify.com";
const LEGAL_SQL = join(SUPABASE_DIR, "..", "docs/v2/compliance/t_legal_doc.sql");
const V = "2026-12-01";
let pool: pg.Pool;
let rpc: ReturnType<typeof pgRpc>;
let advId: number;
let fake: FakeAdmin;

const deps = () => ({
  rpc,
  client: async (s: string) => (s === ADV ? new ShopifyClient(s, fake.token, { fetch: fake.fetch, sleep: fake.sleep, now: fake.now }) : null),
});
const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();
const counts = async (dealId: number) => (await q<Record<string, number>>(pool, `
  select count(*) filter (where status = 'available')::int available, count(*) filter (where status = 'void')::int void,
         count(*) filter (where status = 'void' and shopify_deleted_at is null)::int undeleted
    from t_issued_code where deal_id = $1`, [dealId]))[0];
type Offer = { id: string; version: number; status: string; replacedById: string | null; liftTest: boolean;
  validityDays: number; cohort: { no: number; expiresAt: string; available: number } | null };

before(async () => {
  await resetDb({ seed: false });
  pool = newPool(10);
  rpc = pgRpc(pool);
  await pool.query(`do $$ begin perform cron.unschedule(jobname) from cron.job where jobname like 'shoperks_%'; end $$`);
  await pool.query(readFileSync(LEGAL_SQL, "utf8"));
  advId = await shop(pool, ADV);
  await pool.query("update t_shop_install set is_advertiser = true, advertiser_enabled_at = now() where id = $1", [advId]);
  await rpc("fn_legal_accept", { p_shop_id: advId, p_doc: "advertiser_terms", p_version: V, p_user: "42" });
  await brand(pool, advId, "Integ", ADV);
  fake = new FakeAdmin(ADV);
});
after(async () => { await pool?.end(); });

let first: Offer;

test("WP8 offer defaults (lead decisions): validityDays 21, liftTest on; cohort null until the job runs", async () => {
  first = await rpc("fn_advertiser_offer_create", { p_shop_id: advId,
    p_offer: { title: "15% off", discountType: "percentage", discountValue: 15, endsAt: inDays(40), maxClaims: 300 } }) as Offer;
  // Re-review R1: new copy of an approved brand waits for Shoperks; fn_review_offer puts it live.
  assert.equal(first.status, "pending_review");
  await rpc("fn_review_offer", { p_deal_id: Number(first.id), p_ok: true });
  first = (await rpc("fn_advertiser_offer_json", { p_deal_id: Number(first.id) })) as Offer;
  assert.equal(first.status, "live");
  assert.equal(first.validityDays, 21);
  assert.equal(first.liftTest, true);
  assert.equal(first.cohort, null);
});

test("WP9 job opens a cohort for a WP8 offer; the offer JSON shows it (SCOPE_U2 10.2 cohort)", async () => {
  await runCodePoolRefill(deps());
  await runCodePoolRefill(deps());
  const o = (await rpc("fn_advertiser_offers", { p_shop_id: advId }) as Offer[]).find((x) => x.id === first.id)!;
  assert.ok(o.cohort, "cohort present");
  assert.equal(o.cohort!.no, 1);
  assert.ok(o.cohort!.available > 0);
  const exp = Date.parse(o.cohort!.expiresAt);
  assert.ok(exp >= Date.now() + 21 * 86_400_000, "buyer gets at least validityDays");
});

test("WP8 replaces a version (value change): the job voids the old version's unused codes and deletes them on Shopify", async () => {
  const before = await counts(Number(first.id));
  assert.ok(before.available > 0);
  const v2 = await rpc("fn_advertiser_offer_update", { p_shop_id: advId, p_deal_id: Number(first.id),
    p_patch: { discountValue: 20 } }) as Offer;
  assert.equal(v2.version, 2);
  const old = await q<{ status: string; replaced_by_deal_id: string }>(pool, "select status, replaced_by_deal_id from t_partner_deal where id = $1", [first.id]);
  assert.equal(old[0].status, "ended");
  await runCodePoolRefill(deps());
  await runCodePoolRefill(deps());
  const after = await counts(Number(first.id));
  assert.equal(after.available, 0);
  assert.equal(after.void, before.available);
  assert.equal(after.undeleted, 0, "every void code deleted on Shopify by id");
  assert.equal((await q(pool, "select 1 from t_discount_cohort where deal_id = $1 and status in ('creating','live')", [first.id])).length, 0);
  // the new version has its own cohort and codes
  const nv = (await rpc("fn_advertiser_offers", { p_shop_id: advId }) as Offer[]).find((x) => x.id === v2.id)!;
  assert.ok(nv.cohort && nv.cohort.available > 0);
  first = nv;
});

test("WP8 ends an offer: the job closes its cohorts, voids unused codes and deletes them on Shopify", async () => {
  const ended = await rpc("fn_advertiser_offer_action", { p_shop_id: advId, p_deal_id: Number(first.id), p_action: "end" }) as Offer;
  assert.equal(ended.status, "ended");
  await runCodePoolRefill(deps());
  await runCodePoolRefill(deps());
  const c = await counts(Number(first.id));
  assert.deepEqual([c.available, c.undeleted], [0, 0]);
  assert.ok(c.void > 0);
  const o = (await rpc("fn_advertiser_offers", { p_shop_id: advId }) as Offer[]).find((x) => x.id === first.id)!;
  assert.equal(o.cohort, null, "no live cohort after the end");
});

test("migrations: validity default 21 in the table and the config; lift columns once (014), 016 lines are no-ops", async () => {
  const col = await q<{ column_default: string }>(pool, `select column_default from information_schema.columns
     where table_name = 't_partner_deal' and column_name = 'validity_days'`);
  assert.equal(col[0].column_default, "21");
  const cfg = await q<{ v: string }>(pool, "select value ->> 'default_validity_days' v from t_targeting_config where key = 'validity'");
  assert.equal(cfg[0].v, "21");
  const lift = await q<{ column_name: string; column_default: string }>(pool, `select column_name, column_default from information_schema.columns
     where table_name = 't_partner_deal' and column_name in ('lift_test','lift_control_bp') order by 1`);
  assert.deepEqual(lift.map((r) => [r.column_name, r.column_default]), [["lift_control_bp", "500"], ["lift_test", "false"]]);
});
