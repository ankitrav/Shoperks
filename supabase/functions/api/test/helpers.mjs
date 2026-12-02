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
// U2 tables that may or may not exist yet (other WPs add them); truncated when present.
const OPTIONAL_TABLES = ['t_discount_cohort', 't_legal_acceptance', 't_attributed_order'];
export async function reset(pool) {
  const opt = (await pool.query(`select t from unnest($1::text[]) t where to_regclass('public.' || t) is not null`,
    [OPTIONAL_TABLES])).rows.map((r) => r.t);
  await pool.query(`truncate ${[...DATA_TABLES, ...opt].join(', ')} restart identity cascade`);
  // Targeting data back to the migration defaults (tests may edit flags, config and affinity rows).
  await pool.query(`update t_feature_flag set enabled = key in ('targeting_affinity','targeting_price_band',
    'ranking_performance_terms','auto_apply_links','advertiser_learning')`);
  await pool.query(`update t_targeting_config set value = case key
      when 'ranking' then '{"affinity_step":0.15,"affinity_max_weight":3,"redeem_neutral":0.25,"interest_boost":1.25}'::jsonb
      when 'price_band' then '{"full_upto":1.5,"mid_upto":3,"mid_factor":0.75,"low_upto":6,"low_factor":0.5}'::jsonb
      when 'validity' then jsonb_set(value, '{min_days_left_to_serve}', '14') else value end`);
  if (affinitySeed === null) affinitySeed = (await pool.query('select * from t_category_affinity')).rows;
  await pool.query('delete from t_category_affinity');
  await pool.query(`insert into t_category_affinity (host_category, brand_category, weight, note)
    select x.host_category, x.brand_category, x.weight, x.note from jsonb_to_recordset($1::jsonb)
      as x(host_category text, brand_category text, weight smallint, note text)`, [JSON.stringify(affinitySeed)]);
}
let affinitySeed = null;

/** Feature flag on/off (t_feature_flag, migration 013). */
export async function flag(pool, key, enabled) {
  await pool.query('update t_feature_flag set enabled = $2 where key = $1', [key, enabled]);
}

/** Host granted read_orders: unique-code offers may be served there (canVerifyOrders). */
export async function verifyHost(pool, shopId, scopes = 'read_orders,write_discounts') {
  await pool.query('update t_shop_install set granted_scopes = $2 where id = $1', [shopId, scopes]);
}

/**
 * Available unique codes for a deal. When migration 015 (discount cohorts) is present, also opens a live
 * cohort expiring in `expiresInDays` and tags the codes with it (selection reads the current cohort);
 * without 015 the codes are counted per deal and the deal valid_till is the expiry (U1 behaviour).
 */
export async function uniqueCodes(pool, dealId, advertiserShopId, codes, { expiresInDays = 30 } = {}) {
  await pool.query(`update t_partner_deal set code_mode = 'unique' where id = $1`, [dealId]);
  let cohortId = null;
  if ((await pool.query(`select to_regclass('public.t_discount_cohort') t`)).rows[0].t) {
    const r = await pool.query(
      `insert into t_discount_cohort (deal_id, cohort_no, serve_from, serve_until, code_expires_at, status)
       values ($1, coalesce((select max(cohort_no) + 1 from t_discount_cohort where deal_id = $1), 1),
               now() - interval '1 hour', now() + interval '6 days',
               greatest(now() + make_interval(days => $2), now() + interval '6 days' + interval '14 days'), 'live')
       returning id`, [dealId, expiresInDays]);
    cohortId = Number(r.rows[0].id);
  } else {
    await pool.query(`update t_partner_deal set valid_till = now() + make_interval(days => $2) where id = $1`, [dealId, expiresInDays]);
  }
  for (const code of codes) {
    if (cohortId) {
      await pool.query(`insert into t_issued_code (deal_id, advertiser_shop_id, code, status, cohort_id) values ($1, $2, $3, 'available', $4)`,
        [dealId, advertiserShopId, code, cohortId]);
    } else {
      await pool.query(`insert into t_issued_code (deal_id, advertiser_shop_id, code, status) values ($1, $2, $3, 'available')`,
        [dealId, advertiserShopId, code]);
    }
  }
  return cohortId;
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
                                 min_order_amount, currency, code_mode, redeem_min_subtotal, discount_type, discount_value)
     values ($1, $2, $3, coalesce($4, now() + interval '60 days'), $5, $6, $7, $8, $9, $10, $11, $12) returning id`,
    [brandId, o.code ?? `CODE${brandId}${Math.floor(Math.random() * 1e6)}`, o.title ?? `Deal of brand ${brandId}`,
     o.validTill ?? null, o.maxAllocations ?? 1000, o.allocatedCount ?? 0, o.minOrderAmount ?? 0,
     o.currency ?? null, o.codeMode ?? 'shared', o.redeemMinSubtotal ?? 0, o.discountType ?? null, o.discountValue ?? null]);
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
