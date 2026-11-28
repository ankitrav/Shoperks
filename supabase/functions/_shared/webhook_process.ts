// Topic processing shared by the `webhooks` function (live delivery) and `jobs/webhook_retry`.
// Must be idempotent: a receipt can be processed again after a crash or failure.

import type { BackendDb } from "./db.ts";
import { ORDER_TOPICS, processOrderTopic, REFUND_TOPIC } from "./orders.ts";

export type ProcessResult = "processed" | "ignored";

// Topics the U1 toml subscribes to. Order topics arrive with the U2 profile (WP10, _shared/orders.ts).
export const U1_TOPICS = ["app/uninstalled", "app/scopes_update"];
export const U2_TOPICS = [...ORDER_TOPICS, REFUND_TOPIC];

/** triggeredAt: X-Shopify-Triggered-At of the delivery (or the receipt time on a retry). */
export async function processWebhook(
  db: BackendDb, topic: string, shop: string, body: Record<string, unknown>, triggeredAt: string | null = null,
): Promise<ProcessResult> {
  switch (topic) {
    case "app/uninstalled": {
      // A late delivery (Shopify retries for up to 4 h) that predates a reinstall or an admin session
      // must not mark the reinstalled shop uninstalled again (review L5).
      const id = await db.shopUninstalled(shop, triggeredAt);
      return id === null && triggeredAt ? "ignored" : "processed";
    }
    case "app/scopes_update": {
      // Payload: { id, previous: string[], current: string[], updated_at }
      const current = Array.isArray(body.current) ? body.current.map(String) : null;
      if (!current) return "ignored";
      await db.scopesUpdate(shop, current.join(","));
      return "processed";
    }
    case "orders/create":
    case "orders/paid":
    case "orders/cancelled":
    case "refunds/create":
      return await processOrderTopic(db.rpc, topic, shop, body);
    default:
      return "ignored";
  }
}
