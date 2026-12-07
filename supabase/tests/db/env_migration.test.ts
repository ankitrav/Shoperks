// WP15: migration 013 (feature flags, targeting config, job URLs from Vault). No migration may contain a
// production identifier; job commands read `functions_base` from Vault at run time and send nothing
// without it. pg_net is absent locally, so a stub `net.http_post` records what a job would send.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { MIGRATIONS_DIR, migrationFiles, newPool, q, resetDb } from "../lib/pg.ts";

const PROD = ["uaokecumrzewyrtxzxov", "f8fafa2631a520fdb037fa9649af2d95", "shoperks-dtpxf0et", "shoperks.in"];
const M013 = "20261128000013_u2_env_flags.sql";
const M007 = "20261128000007_v2_retention_cron.sql";
const FAKE_BASE = "https://abcdefghijklmnopqrst.supabase.co/functions/v1/";
let pool: pg.Pool;
const apply = (f: string) => pool.query(readFileSync(join(MIGRATIONS_DIR, f), "utf8"));

before(async () => {
  await resetDb();
  pool = newPool(4);
});
after(async () => {
  await pool?.query("drop schema if exists net cascade").catch(() => {});
  await pool?.end();
});

test("no migration contains a production ref, client id, store or domain", () => {
  for (const f of migrationFiles()) {
    const sql = readFileSync(join(MIGRATIONS_DIR, f), "utf8");
    for (const p of PROD) assert.ok(!sql.includes(p), `${f} contains ${p}`);
  }
});

test("013 is in the ordered set and re-applies cleanly twice", async () => {
  const files = migrationFiles();
  assert.ok(files.includes(M013) && files.indexOf(M013) === files.findIndex((f) => f.includes("_u2_")), "013 is the first U2 migration");
  await assert.doesNotReject(apply(M013));
  await assert.doesNotReject(apply(M013));
  // 8 flags from 013 plus merchant_approval_default from 023 (5.6.3 fallback).
  assert.equal((await q(pool, "select count(*)::int n from t_feature_flag"))[0].n, 9);
  assert.equal((await q(pool, "select count(*)::int n from t_targeting_config"))[0].n, 5);
});

test("flags: defaults, unknown key is false, founder edits survive a re-apply", async () => {
  const flag = async (k: string) => (await q<{ v: boolean }>(pool, "select public.fn_flag($1) v", [k]))[0].v;
  // Review U2 L9: every U2 behaviour flag is seeded OFF (turned on one by one in ROLLOUT_U2 step 11); only the U1
  // ranking term starts on.
  const seeded = await q<{ key: string; enabled: boolean }>(pool, "select key, enabled from t_feature_flag order by key");
  assert.deepEqual(seeded.filter((r) => r.enabled).map((r) => r.key), ["ranking_performance_terms"]);
  for (const k of ["targeting_affinity", "targeting_price_band", "auto_apply_links", "advertiser_learning", "expiry_reminders"]) {
    assert.equal(await flag(k), false, k);
  }
  assert.equal(await flag("lift_test"), false);
  assert.equal(await flag("buyer_personalisation"), false);
  assert.equal(await flag("merchant_approval_default"), false, "023: 5.6.3 fallback ships off");
  assert.equal(await flag("no_such_flag"), false);
  await pool.query("update t_feature_flag set enabled = true where key = 'lift_test'");
  await apply(M013);
  assert.equal(await flag("lift_test"), true, "on conflict do nothing keeps the edited value");
  await pool.query("update t_feature_flag set enabled = false where key = 'lift_test'");
});

test("fn_job_command: no ref inside, reads functions_base and jobs_secret, rejects bad names", async () => {
  const cmd = (await q<{ c: string }>(pool, "select app_private.fn_job_command('webhook_retry') c"))[0].c;
  assert.match(cmd, /name = 'functions_base'/);
  assert.match(cmd, /name = 'jobs_secret'/);
  assert.match(cmd, /'\/jobs\/webhook_retry'/);
  assert.doesNotMatch(cmd, /supabase\.co/);
  await assert.rejects(pool.query("select app_private.fn_job_command('Bad-Name')"), /bad job name/);
  await assert.rejects(pool.query("select app_private.fn_schedule_job('other_job', '* * * * *', 'webhook_retry')"), /bad cron job name/);
});

test("without pg_net the HTTP jobs are not scheduled (local tests)", async () => {
  const jobs = await q<{ jobname: string }>(pool, "select jobname from cron.job where jobname in ('shoperks_token_keepalive','shoperks_webhook_retry')");
  assert.deepEqual(jobs, []);
});

test("with pg_net (stub): 007 and 013 schedule the jobs; the URL comes from Vault at run time", async () => {
  await pool.query(`
    create schema if not exists net;
    create table if not exists net.calls (url text, headers jsonb);
    create or replace function net.http_post(url text, body jsonb default '{}', params jsonb default '{}',
      headers jsonb default '{}', timeout_milliseconds int default 5000) returns bigint
    language sql as $f$ insert into net.calls values (url, headers) returning 1::bigint $f$;`);
  const runJob = async (name: string) => {
    const [{ command }] = await q<{ command: string }>(pool, "select command from cron.job where jobname = $1", [name]);
    await pool.query(command);
    return command;
  };
  for (const f of [M007, M013]) {
    await apply(f);
    const jobs = await q<{ jobname: string; schedule: string }>(pool,
      "select jobname, schedule from cron.job where jobname in ('shoperks_token_keepalive','shoperks_webhook_retry') order by jobname");
    assert.deepEqual(jobs, [
      { jobname: "shoperks_token_keepalive", schedule: "17 21 * * *" },
      { jobname: "shoperks_webhook_retry", schedule: "*/5 * * * *" },
    ], f);

    // No functions_base secret: the job runs and sends nothing.
    await pool.query("delete from vault.secrets_local; delete from net.calls");
    const command = await runJob("shoperks_webhook_retry");
    assert.doesNotMatch(command, /supabase\.co/, `${f}: no URL in the command`);
    assert.deepEqual(await q(pool, "select * from net.calls"), []);

    // With the secrets: the URL is built from functions_base (trailing slash or not).
    for (const base of [FAKE_BASE, FAKE_BASE.slice(0, -1)]) {
      await pool.query("delete from vault.secrets_local; delete from net.calls");
      await pool.query("insert into vault.secrets_local values ('functions_base', $1), ('jobs_secret', 's3cret')", [base]);
      await runJob("shoperks_webhook_retry");
      await runJob("shoperks_token_keepalive");
      const calls = await q<{ url: string; headers: Record<string, string> }>(pool, "select * from net.calls order by url");
      assert.deepEqual(calls.map((c) => c.url), [`${FAKE_BASE}jobs/token_keepalive`, `${FAKE_BASE}jobs/webhook_retry`]);
      assert.equal(calls[0].headers["x-jobs-secret"], "s3cret");
    }
  }
  const n = (await q<{ n: number }>(pool, "select count(*)::int n from cron.job"))[0].n;
  await apply(M013);
  assert.equal((await q<{ n: number }>(pool, "select count(*)::int n from cron.job"))[0].n, n, "re-apply: same jobs");
  await pool.query("delete from vault.secrets_local; drop schema net cascade");
  await pool.query("select cron.unschedule(jobname) from cron.job where jobname in ('shoperks_token_keepalive','shoperks_webhook_retry')");
});
