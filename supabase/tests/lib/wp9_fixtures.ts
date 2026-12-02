// DB fixtures shared by the WP9/WP10 tests: an advertiser shop with a brand and a live unique-code deal, a host.
import type pg from "pg";
import { q } from "./pg.ts";

export async function shop(pool: pg.Pool, domain: string, scopes = "read_orders,write_discounts", currency = "INR"): Promise<number> {
  const r = await q<{ id: number }>(pool, `insert into t_shop_install (shop_domain, currency, granted_scopes, categories)
     values ($1, $2, $3, '{pets}') on conflict (shop_domain) do update set granted_scopes = excluded.granted_scopes, uninstalled_at = null
     returning id`, [domain, currency, scopes]);
  return Number(r[0].id);
}

export async function brand(pool: pg.Pool, shopId: number, name: string, domain: string): Promise<number> {
  const r = await q<{ id: number }>(pool, `insert into t_partner_brand (store_type, store_identifier, name, shop_id, categories, website, review_status)
     values ('shopify', $1, $2, $3, '{footwear}', $4, 'approved') returning id`, [domain, name, shopId, `https://${domain}`]);
  return Number(r[0].id);
}

export async function uniqueDeal(pool: pg.Pool, brandId: number, o: Record<string, unknown> = {}): Promise<number> {
  const r = await q<{ id: number }>(pool, `insert into t_partner_deal (brand_id, code, title, code_mode, status, discount_type, discount_value,
       currency, redeem_min_subtotal, validity_days, end_time, valid_till, max_allocations, pool_low_watermark, code_prefix)
     values ($1, null, $2, 'unique', 'live', 'percentage', 15, 'INR', $3, $4, now() + interval '60 days', now() + interval '120 days', $5, $6, $7)
     returning id`,
    [brandId, o.title ?? "15% off", o.minSubtotal ?? 0, o.validityDays ?? 21, o.maxAllocations ?? 5000, o.watermark ?? 100, o.prefix ?? null]);
  return Number(r[0].id);
}

/** Moves every cohort of a deal (and its codes' times) back by `seconds`, as if that much time had passed. */
export async function age(pool: pg.Pool, dealId: number, seconds: number) {
  await pool.query(`update t_discount_cohort set serve_from = serve_from - make_interval(secs => $2),
       serve_until = serve_until - make_interval(secs => $2), code_expires_at = code_expires_at - make_interval(secs => $2)
     where deal_id = $1`, [dealId, seconds]);
}
