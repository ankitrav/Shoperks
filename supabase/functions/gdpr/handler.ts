// Shopify mandatory compliance webhooks: customers/data_request, customers/redact, shop/redact.
// Auth: HMAC-SHA256 against SHOPIFY_API_SECRET (fail closed). Pure handler; index.ts wires deps.
//
// v2 (WP7) changes vs v1:
// - customers/redact also nulls the contact hash (and matches claims by hash, not only by email),
//   only for claims made on the requesting shop, plus claims on the orders in orders_to_redact.
// - shop/redact deletes the shop's tokens, settings, brand rules, category blocks, payout account,
//   host orders and budget, scrubs buyer contacts of that store's claims (fn_shop_redact).

import type { BackendDb } from "../_shared/db.ts";
import { sha256Hex, verifyShopifyWebhook } from "../_shared/hmac.ts";
import { errorJson, json, logError } from "../_shared/http.ts";

/** Portal order id (same encoding as api/lib/handlers.ts publicId) for a Shopify order on this shop. */
export function shopifyOrderPid(orderId: string, shop: string): string {
  return btoa(`shopify:${orderId}:${shop}`).replaceAll("=", "").replaceAll("+", "-").replaceAll("/", "_");
}

export interface GdprDeps {
  db: BackendDb;
  secret: string | undefined;
}

export async function handleGdpr(req: Request, deps: GdprDeps): Promise<Response> {
  if (req.method !== "POST") return errorJson("method_not_allowed", 405);

  const raw = new Uint8Array(await req.arrayBuffer());
  if (!deps.secret) {
    console.error("SHOPIFY_API_SECRET not configured");
    return errorJson("unauthorized", 401);
  }
  if (!(await verifyShopifyWebhook(deps.secret, raw, req.headers.get("x-shopify-hmac-sha256")))) {
    return errorJson("unauthorized", 401);
  }

  const topic = req.headers.get("x-shopify-topic") ?? "";
  let payload: Record<string, unknown> = {};
  try {
    const v = JSON.parse(new TextDecoder().decode(raw));
    if (v && typeof v === "object") payload = v;
  } catch { /* keep empty */ }
  const shopDomain = String(req.headers.get("x-shopify-shop-domain") ?? payload.shop_domain ?? "").toLowerCase().trim();

  let logId: number;
  try {
    logId = await deps.db.gdprLog(topic, shopDomain, payload);
  } catch (e) {
    logError("gdpr audit log failed", e, { topic });
    return errorJson("receipt_failed", 500); // Shopify retries; nothing is lost
  }

  try {
    if (topic === "customers/redact") {
      const customer = (payload.customer ?? {}) as Record<string, unknown>;
      const email = String(customer.email ?? "").toLowerCase().trim();
      // orders_to_redact: also remove claims made on these orders with another email (review L1).
      const orders = Array.isArray(payload.orders_to_redact) ? payload.orders_to_redact : [];
      const pids = orders.map((o) => String(o ?? "").trim()).filter((o) => /^\d{1,20}$/.test(o)).slice(0, 500)
        .map((o) => shopifyOrderPid(o, shopDomain));
      if (shopDomain && (email || pids.length)) {
        await deps.db.customerRedact(shopDomain, email, email ? await sha256Hex(email) : "", pids);
      }
    } else if (topic === "shop/redact") {
      if (shopDomain) await deps.db.shopRedact(shopDomain);
    }
    // customers/data_request: logged above; support follows up within 30 days per policy.
    await deps.db.gdprProcessed(logId);
  } catch (e) {
    logError("gdpr processing error", e, { topic });
    // Still 200: signature was valid and the request is durably logged for manual processing.
  }
  return json({ ok: true });
}
