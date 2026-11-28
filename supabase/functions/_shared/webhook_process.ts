// Topic processing shared by the `webhooks` function (live delivery) and `jobs/webhook_retry`.
// Must be idempotent: a receipt can be processed again after a crash or failure.

import type { BackendDb } from "./db.ts";

export type ProcessResult = "processed" | "ignored";

// Topics the U1 toml subscribes to. Order topics arrive in U2 (WP10) and are ignored until then.
export const U1_TOPICS = ["app/uninstalled", "app/scopes_update"];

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
    default:
      return "ignored";
  }
}
