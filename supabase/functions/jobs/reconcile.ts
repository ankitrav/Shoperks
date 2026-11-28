// jobs/reconcile_orders (hourly; WP10, SCOPE 7.4). Catches order webhooks that never arrived (or failed for
// good): for each shop with unverified claims (host) or outstanding Shoperks codes (advertiser) in the window,
// reads orders updated since the shop's cursor (max 48 h back, read_orders only) and applies each one through the
// same fn_order_apply as the webhook, refunds included (counted once per refund id). Replays are no-ops.

import type { Rpc } from "../_shared/db.ts";
import { applyOrder, readUpdatedOrders } from "../_shared/orders.ts";
import type { ShopifyClient } from "../_shared/shopify.ts";

export interface ReconcileDeps {
  rpc: Rpc;
  client: (shopDomain: string, shopId: number) => Promise<ShopifyClient | null>;
  now?: () => Date;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

type Row = Record<string, unknown>;
const rows = (d: unknown): Row[] => (d == null ? [] : (Array.isArray(d) ? d : [d]) as Row[]);

export async function runReconcile(deps: ReconcileDeps): Promise<Record<string, unknown>> {
  const holder = crypto.randomUUID();
  if (await deps.rpc("fn_job_lease", { p_name: "reconcile_orders", p_seconds: 1800, p_holder: holder }) !== true) {
    return { skipped: "lease_held" };
  }
  const stats = { shops: 0, orders: 0, redemptions: 0, verifiedClaims: 0, attributed: 0, errors: 0, noClient: 0 };
  try {
    for (const s of rows(await deps.rpc("fn_reconcile_shops", { p_limit: 50 }))) {
      const shop = String(s.shop_domain), shopId = Number(s.shop_id);
      const startedAt = (deps.now ?? (() => new Date()))();
      let c: ShopifyClient | null = null;
      try { c = await deps.client(shop, shopId); } catch { c = null; }
      if (!c) {
        stats.noClient++;
        await deps.rpc("fn_reconcile_done", { p_shop_id: shopId, p_cursor: null, p_error: "no_client" });
        continue;
      }
      stats.shops++;
      try {
        const { orders, complete, lastUpdatedAt } = await readUpdatedOrders(c, shop, new Date(String(s.since)));
        for (const o of orders) {
          const r = await applyOrder(deps.rpc, shop, o);
          stats.orders++;
          stats.redemptions += Number(r?.redemptions ?? 0);
          stats.verifiedClaims += Number(r?.verifiedClaims ?? 0);
          if (r?.attributed) stats.attributed++;
        }
        // Complete read: next run starts from when this one started. Partial read: from the last order read.
        const cursor = complete ? startedAt.toISOString() : (lastUpdatedAt ?? String(s.since));
        await deps.rpc("fn_reconcile_done", { p_shop_id: shopId, p_cursor: cursor, p_error: null });
      } catch (e) {
        stats.errors++;
        deps.log?.("reconcile shop failed", { shopId, error: (e as Error)?.message });
        await deps.rpc("fn_reconcile_done", { p_shop_id: shopId, p_cursor: null, p_error: (e as Error)?.message ?? "error" }).catch(() => {});
      }
    }
  } finally {
    await deps.rpc("fn_job_release", { p_name: "reconcile_orders", p_holder: holder }).catch(() => {});
  }
  return stats;
}
