// Local Postgres harness for the offer engine. Never points at Supabase.
// Builds a fresh database: v1 prod schema copy + draft migrations 001..006 + 010 (007 needs pg_cron; skipped).
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import pg from 'pg';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../../..');
const DRAFTS = path.join(repo, 'supabase/migrations_v2_draft');
const ADMIN_URL = process.env.TEST_PG_ADMIN_URL || 'postgres://postgres@127.0.0.1:5436/postgres';
if (/supabase\.(co|com)/.test(ADMIN_URL)) throw new Error('refusing to run tests against Supabase');

// Known defects in builder A's drafts, patched in memory only (reported in docs/v2/CHANGES_offer-engine.md).
export const DRAFT_PATCHES = [];
function patchDraft(file, sql) {
  if (file.startsWith('006') && /::date day,/.test(sql)) {
    DRAFT_PATCHES.push('006: "::date day" -> "::date as day"');
    sql = sql.replace(/::date day,/g, '::date as day,');
  }
  const UNIQUE_BRANCH = "  if v_deal.code_mode = 'unique' then";
  if (file.startsWith('006') && sql.includes(UNIQUE_BRANCH) && !/null::bigint as id, null::text as code into v_code/.test(sql)) {
    // shared-code deals never assign v_code, so "v_code.id" raises 'record "v_code" is not assigned yet'
    DRAFT_PATCHES.push('006: fn_claim_offer initialises v_code before the unique-code branch');
    sql = sql.replace(UNIQUE_BRANCH, "  select null::bigint as id, null::text as code into v_code;\n" + UNIQUE_BRANCH);
  }
  return sql;
}

export async function setupDb(name = 'shoperks_offer_test') {
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name}`);
  await admin.end();
  const url = ADMIN_URL.replace(/\/[^/]*$/, `/${name}`);
  // Session time zone deliberately NOT UTC, to prove the rollup buckets by UTC explicitly.
  const pool = new pg.Pool({ connectionString: url, max: 8, options: '-c TimeZone=Asia/Kolkata' });
  await pool.query(readFileSync(path.join(here, 'sql/000_v1_schema.sql'), 'utf8'));
  const files = readdirSync(DRAFTS).filter((f) => /^\d{3}_.*\.sql$/.test(f)).sort();
  for (const f of files) {
    if (f.startsWith('007')) continue; // pg_cron / pg_net not available locally
    const sql = patchDraft(f, readFileSync(path.join(DRAFTS, f), 'utf8'));
    try { await pool.query(sql); } catch (e) { throw new Error(`${f}: ${e.message}`); }
  }
  return { pool, rpc: makeRpc(pool) };
}

/** supabase.rpc() look-alike: named args; scalar functions return the value, set-returning return rows. */
export function makeRpc(pool) {
  return async (fn, args) => {
    const names = Object.keys(args);
    const vals = names.map((k) => {
      const v = args[k];
      return v !== null && typeof v === 'object' && !Array.isArray(v) ? JSON.stringify(v) : v;
    });
    const call = names.map((k, i) => `${k} => $${i + 1}`).join(', ');
    const res = await pool.query(`select * from public.${fn}(${call})`, vals);
    if (res.fields.length === 1 && res.fields[0].name === fn) return res.rows[0]?.[fn] ?? null;
    return res.rows;
  };
}

const DATA_TABLES = [
  't_redemption', 't_host_order', 't_issued_code', 't_code_import_job', 't_offer_serve', 't_daily_metrics',
  't_coupon_allocation', 't_event_log', 't_partner_order', 't_order_ingest_log', 't_host_brand_rule',
  't_host_category_block', 't_host_settings', 't_partner_deal', 't_partner_brand', 't_shop_install',
  't_metrics_rollup_state',
];
export async function reset(pool) {
  await pool.query(`truncate ${DATA_TABLES.join(', ')} restart identity cascade`);
}

export async function shop(pool, domain, o = {}) {
  const r = await pool.query(
    `insert into t_shop_install (shop_domain, categories, currency, uninstalled_at)
     values ($1, $2, $3, $4) returning id`,
    [domain, o.categories ?? [], o.currency ?? 'INR', o.uninstalledAt ?? null]);
  return Number(r.rows[0].id);
}

let brandSeq = 0;
export async function brand(pool, name, o = {}) {
  brandSeq++;
  const r = await pool.query(
    `insert into t_partner_brand (store_type, store_identifier, name, website, categories, shop_id, is_demo, review_status)
     values ('shopify', $1, $2, $3, $4, $5, $6, $7) returning id`,
    [o.storeIdentifier ?? `brand-${brandSeq}-${name.toLowerCase()}.myshopify.com`, name,
     o.website ?? `https://${name.toLowerCase()}.example`, o.categories ?? [], o.shopId ?? null,
     o.isDemo ?? false, o.reviewStatus ?? 'approved']);
  return Number(r.rows[0].id);
}

export async function deal(pool, brandId, o = {}) {
  const r = await pool.query(
    `insert into t_partner_deal (brand_id, code, title, valid_till, max_allocations, allocated_count,
                                 min_order_amount, currency, code_mode)
     values ($1, $2, $3, coalesce($4, now() + interval '60 days'), $5, $6, $7, $8, $9) returning id`,
    [brandId, o.code ?? `CODE${brandId}${Math.floor(Math.random() * 1e6)}`, o.title ?? `Deal of brand ${brandId}`,
     o.validTill ?? null, o.maxAllocations ?? 1000, o.allocatedCount ?? 0, o.minOrderAmount ?? 0,
     o.currency ?? null, o.codeMode ?? 'shared']);
  return Number(r.rows[0].id);
}

/** Global deal stats used by the score (rolled-up rows on an unrelated host, so they never count for H). */
export async function stats(pool, dealId, brandId, { serves = 0, claims = 0 } = {}) {
  await pool.query(
    `insert into t_daily_metrics (day, host_shop_id, brand_id, deal_id, serves, claims)
     values ((now() at time zone 'utc')::date - 1, 999999, $1, $2, $3, $4)`, [brandId, dealId, serves, claims]);
}

export async function settings(pool, shopId, s) {
  await pool.query(
    `insert into t_host_settings (shop_id, offers_enabled, allow_same_category, approval_mode, max_offers)
     values ($1, $2, $3, $4, $5)
     on conflict (shop_id) do update set offers_enabled = excluded.offers_enabled,
       allow_same_category = excluded.allow_same_category, approval_mode = excluded.approval_mode, max_offers = excluded.max_offers`,
    [shopId, s.offersEnabled ?? true, s.allowSameCategory ?? false, s.approvalMode ?? 'auto', s.maxOffers ?? 6]);
}

export async function rule(pool, shopId, brandId, r) {
  await pool.query(`insert into t_host_brand_rule (shop_id, brand_id, rule) values ($1, $2, $3)`, [shopId, brandId, r]);
}

export async function blockCategory(pool, shopId, cat) {
  await pool.query(`insert into t_host_category_block (shop_id, category) values ($1, $2)`, [shopId, cat]);
}
