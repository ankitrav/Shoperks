// Migration 024 (staging 2026-12-20, E4): Shopify removes the app block on uninstall. After a reinstall the admin
// must say the banner is not added, even with impressions from before the uninstall in the last 30 days.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { newPool, q, resetDb } from "../lib/pg.ts";

const SHOP = "reinstall-health.myshopify.com";
let pool: pg.Pool;
let id: number;

before(async () => {
  await resetDb();
  pool = newPool(2);
  const [r] = await q<{ shop_id: string }>(pool, "select shop_id from fn_shop_session_upsert($1)", [SHOP]);
  id = Number(r.shop_id);
  await pool.query("update t_shop_install set categories = '{home_decor}', onboarding_step = 3, block_seen_at = now() - interval '1 hour' where id = $1", [id]);
  await pool.query(`insert into t_daily_metrics (day, host_shop_id, brand_id, deal_id, impressions, clicks, claims)
                    values (current_date, $1, 0, 0, 3, 1, 1)`, [id]);
});
after(async () => { await pool?.end(); });

const health = async () => (await q<{ h: string }>(pool, "select fn_admin_bootstrap($1)->>'health' h", [id]))[0].h;

test("installed with impressions: live", async () => {
  assert.equal(await health(), "live");
});

test("uninstall clears block_seen_at; reinstall shows not_added despite earlier impressions", async () => {
  await q(pool, "select fn_shop_uninstalled($1)", [SHOP]);
  const [row] = await q<{ seen: boolean; un: boolean }>(pool,
    "select block_seen_at is not null seen, uninstalled_at is not null un from t_shop_install where id = $1", [id]);
  assert.deepEqual([row.seen, row.un], [false, true]);
  await q(pool, "select * from fn_shop_session_upsert($1)", [SHOP]);
  assert.equal(await health(), "not_added");
  const [b] = await q<{ b: { blockSeen: boolean; step: number } }>(pool, "select fn_admin_bootstrap($1)->'onboarding' b", [id]);
  assert.equal(b.b.blockSeen, false);
  assert.equal(b.b.step, 3, "categories and finished setup are kept");
});

test("block placed again (editor ping): live again", async () => {
  await pool.query("update t_shop_install set block_seen_at = now() where id = $1", [id]);
  assert.equal(await health(), "live");
});

test("fresh install with no impressions and no block: not_added; block only: waiting", async () => {
  const [r] = await q<{ shop_id: string }>(pool, "select shop_id from fn_shop_session_upsert($1)", ["fresh-health.myshopify.com"]);
  const fid = Number(r.shop_id);
  assert.equal((await q<{ h: string }>(pool, "select fn_admin_bootstrap($1)->>'health' h", [fid]))[0].h, "not_added");
  await pool.query("update t_shop_install set block_seen_at = now() where id = $1", [fid]);
  assert.equal((await q<{ h: string }>(pool, "select fn_admin_bootstrap($1)->>'health' h", [fid]))[0].h, "waiting");
});
