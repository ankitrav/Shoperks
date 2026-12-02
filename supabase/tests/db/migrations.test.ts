// WP1: migrations apply cleanly in order on the v1 prod schema, re-apply safely, RLS deny-by-default,
// no grants to anon/authenticated on new functions, legacy data backfilled.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { MIGRATIONS_DIR, migrationFiles, migrationSeq, newPool, PG_CONFIG, q, resetDb, SUPABASE_DIR } from "../lib/pg.ts";

const U2_DRAFTS = join(SUPABASE_DIR, "migrations_v2_draft_u2");

let pool: pg.Pool;
before(async () => {
  await resetDb({ migrations: 0 });
  pool = newPool();
});
after(async () => { await pool?.end(); });

const V1_TABLES = ["t_coupon_allocation", "t_event_log", "t_gdpr_request", "t_order_ingest_log", "t_partner_brand",
  "t_partner_deal", "t_partner_order", "t_shop_install"];

test("each migration applies cleanly in order on the v1 schema", async () => {
  const files = migrationFiles();
  // 001..008, then 010 onwards with no gap (009 never existed). Checked by sequence number, not by file count,
  // so a later migration (022, ...) does not break this test: U1 prefix fixed, then strictly +1 from 013.
  const seqs = files.map(migrationSeq);
  assert.deepEqual(seqs.slice(0, 11), [1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12]);
  assert.deepEqual(seqs.slice(11), Array.from({ length: seqs.length - 11 }, (_, i) => 13 + i), "no gap or duplicate after 012");
  // Update 2 (013 to 021) is final: every U2 file is present, and no stale U2 draft shadows a final number.
  // 020 is WP11 (advertiser analytics), 021 is WP21 (lift report; renumbered from 020 at the wave 3 merge).
  for (let n = 13; n <= 21; n++) assert.ok(seqs.includes(n), `migration ${n} present`);
  assert.match(files[seqs.indexOf(20)], /_u2_advertiser_analytics\.sql$/);
  assert.match(files[seqs.indexOf(21)], /_u2_lift_report\.sql$/);
  const drafts = existsSync(U2_DRAFTS) ? readdirSync(U2_DRAFTS).filter((f) => f.endsWith(".sql")) : [];
  assert.deepEqual(drafts.filter((f) => seqs.includes(migrationSeq(f))), [], "stale U2 drafts with a final file");
  for (const f of files) {
    await assert.doesNotReject(pool.query(readFileSync(join(MIGRATIONS_DIR, f), "utf8")), `apply ${f}`);
  }
});

test("re-applying every migration is a no-op (idempotent DDL, cron upsert)", async () => {
  const before = await q(pool, "select count(*)::int n from cron.job");
  for (const f of migrationFiles()) {
    await assert.doesNotReject(pool.query(readFileSync(join(MIGRATIONS_DIR, f), "utf8")), `re-apply ${f}`);
  }
  const after = await q(pool, "select count(*)::int n from cron.job");
  assert.deepEqual(after, before);
  assert.equal((await q(pool, "select count(*)::int n from t_category"))[0].n, 27);
});

test("RLS enabled with zero policies on every table in public and app_private", async () => {
  const rows = await q<{ tbl: string; rls: boolean }>(pool, `
    select n.nspname || '.' || c.relname tbl, c.relrowsecurity rls
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where c.relkind = 'r' and n.nspname in ('public', 'app_private')`);
  assert.ok(rows.length >= 25, `tables: ${rows.length}`);
  const off = rows.filter((r) => !r.rls).map((r) => r.tbl);
  assert.deepEqual(off, [], "tables without RLS");
  const pol = await q(pool, "select * from pg_policies where schemaname in ('public','app_private')");
  assert.equal(pol.length, 0);
});

test("anon cannot read any table nor call any v2 function; app_private is invisible", async () => {
  const c = new pg.Client(PG_CONFIG);
  await c.connect();
  try {
    await c.query("set role anon");
    const tables = (await c.query(`select c.relname from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'`)).rows;
    for (const t of tables) {
      const r = await c.query(`select count(*)::int n from public.${t.relname}`);
      assert.equal(r.rows[0].n, 0, `anon sees rows in ${t.relname}`);
    }
    await assert.rejects(c.query("select * from app_private.shop_token"), /permission denied/);
    const fns = (await c.query(`
      select p.oid::regprocedure::text sig from pg_proc p
       where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
         and p.proname not in ('fn_check_categories')`)).rows;
    for (const f of fns) {
      const ok = (await c.query(`select has_function_privilege('anon', $1, 'execute') e`, [f.sig])).rows[0].e;
      assert.equal(ok, false, `anon can execute ${f.sig}`);
    }
    const auth = (await c.query(`select has_function_privilege('authenticated', 'public.fn_claim_offer(bigint,text,bigint,text,text,text)', 'execute') e`)).rows[0].e;
    assert.equal(auth, false);
  } finally {
    await c.end();
  }
});

test("service_role can execute the RPCs", async () => {
  const r = await q<{ e: boolean }>(pool, `select has_function_privilege('service_role', 'public.fn_shop_redact(text)', 'execute') e`);
  assert.equal(r[0].e, true);
});

test("legacy data backfilled: categories mapped, demo flagged, claim code copied", async () => {
  const brands = await q<{ name: string; categories: string[]; is_demo: boolean }>(pool,
    "select name, categories, is_demo from t_partner_brand order by id");
  assert.deepEqual(brands.map((b) => b.categories), [["jewelry_watches"], ["beauty_skincare"], ["fitness_sports"]]);
  assert.ok(brands.every((b) => b.is_demo));
  const alloc = await q(pool, "select code, status from t_coupon_allocation");
  assert.deepEqual(alloc, [{ code: "GLOW200", status: "claimed" }]);
  const deal = await q(pool, "select code_mode, status from t_partner_deal where id = 1");
  assert.deepEqual(deal, [{ code_mode: "shared", status: "live" }]);
});

test("v1 tables keep their columns (additive only)", async () => {
  for (const t of V1_TABLES) {
    const r = await q(pool, `select count(*)::int n from information_schema.columns where table_schema='public' and table_name=$1`, [t]);
    assert.ok((r[0] as { n: number }).n > 0);
  }
  const notNull = await q(pool, `select is_nullable from information_schema.columns where table_name='t_partner_deal' and column_name='code'`);
  assert.deepEqual(notNull, [{ is_nullable: "YES" }]);
});

test("category trigger rejects unknown codes and more than 3", async () => {
  await assert.rejects(pool.query("update t_shop_install set categories = '{nope}' where id = 1"), /unknown category/);
  await assert.rejects(pool.query("update t_shop_install set categories = '{pets,gifts,other,haircare}' where id = 1"), /at most 3/);
  await pool.query("update t_shop_install set categories = '{pets}' where id = 1");
});

test("one-claim-per-order index fails loudly if v1 data has duplicates", async () => {
  await resetDb({ migrations: 2 });
  await pool.query(`insert into t_coupon_allocation (deal_id, order_public_id, contact_hash, consent_given)
                    values (1, 'pid-legacy-1', 'other-hash', true)`);
  await assert.rejects(pool.query(readFileSync(join(MIGRATIONS_DIR, migrationFiles()[2]), "utf8")), /more than one claim/);
});

test("cron jobs scheduled (purge daily, rollup every 10 min)", async () => {
  await resetDb();
  const jobs = await q(pool, "select jobname, schedule from cron.job order by jobname");
  assert.deepEqual(jobs, [
    { jobname: "shoperks_metrics_rollup", schedule: "*/10 * * * *" },
    { jobname: "shoperks_purge_contacts", schedule: "45 20 * * *" },
  ]); // HTTP jobs need pg_net (absent locally; scheduled on Supabase)
  const rollup = await q<{ command: string }>(pool, "select command from cron.job where jobname = 'shoperks_metrics_rollup'");
  assert.match(rollup[0].command, /fn_metrics_rollup_tick/, "010 re-points the rollup job");
});
