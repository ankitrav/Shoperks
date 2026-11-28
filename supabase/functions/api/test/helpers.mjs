// Local Postgres harness for the offer engine. Never points at Supabase.
// Builds the database with builder A's harness (supabase/tests/lib/pg.ts): Supabase role emulation,
// v1 prod schema copy, then EVERY final migration in supabase/migrations/ (001..008, 010, ...), in order.
// No in-memory patches: the draft defects (006 rollup syntax, fn_claim_offer shared mode) are fixed in
// the final files. Server: PGHOST/PGPORT/PGDATABASE (default 127.0.0.1:5437/shoperks_test, the
// pg_cron-enabled server started by supabase/tests/run.sh). Test files run serially and each rebuilds it.
import pg from 'pg';
import { readFileSync } from 'node:fs';
import { PG_CONFIG, resetDb } from '../../../tests/lib/pg.ts';

/** Buyer consent versions shown by the portal (docs/v2/compliance/legal-docs.lock.json). */
export const CONSENT_VERSION = '2026-12-01';
export const LEGAL_DOCS_SQL = new URL('../../../../docs/v2/compliance/t_legal_doc.sql', import.meta.url);

if (/supabase\.(co|com)/.test(PG_CONFIG.host)) throw new Error('refusing to run tests against Supabase');

export async function setupDb() {
  await resetDb({ seed: false });
  // U2: the versioned legal texts (t_legal_doc, migration 014). In production they are inserted at publication.
  { const c = new pg.Client(PG_CONFIG); await c.connect(); try { await c.query(readFileSync(LEGAL_DOCS_SQL, 'utf8')); } finally { await c.end(); } }
  // Session time zone deliberately NOT UTC, to prove the rollup buckets by UTC explicitly.
  const pool = new pg.Pool({ ...PG_CONFIG, max: 8, options: '-c TimeZone=Asia/Kolkata' });
  // Stop the pg_cron rollup from rewriting t_daily_metrics fixtures mid-test.
  await pool.query(`do $$ begin
    if exists (select 1 from pg_extension where extname = 'pg_cron') then
      perform cron.unschedule(jobname) from cron.job where jobname like 'shoperks_%';
    end if; end $$`);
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
    // Same role as the edge functions (service_role), so missing grants fail here, not in prod.
    const client = await pool.connect();
    try {
      await client.query('set role service_role');
      const res = await client.query(`select * from public.${fn}(${call})`, vals);
      if (res.fields.length === 1 && res.fields[0].name === fn) return res.rows[0]?.[fn] ?? null;
      return res.rows;
    } finally {
      await client.query('reset role').catch(() => {});
      client.release();
    }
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
    [shopId, s.offersEnabled ?? true, s.allowSameCategory ?? false, s.approvalMode ?? 'auto', s.maxOffers ?? 5]);
}

export async function rule(pool, shopId, brandId, r) {
  await pool.query(`insert into t_host_brand_rule (shop_id, brand_id, rule) values ($1, $2, $3)`, [shopId, brandId, r]);
}

export async function blockCategory(pool, shopId, cat) {
  await pool.query(`insert into t_host_category_block (shop_id, category) values ($1, $2)`, [shopId, cat]);
}
