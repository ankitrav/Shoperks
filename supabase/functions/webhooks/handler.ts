// Shopify app webhooks (SCOPE 6.3, 7.4 first block). Pure handler; index.ts wires real deps.
// 200 on success or duplicate, 401 bad HMAC, 500 only if the receipt could not be persisted.

import type { BackendDb } from "../_shared/db.ts";
import { verifyShopifyWebhook } from "../_shared/hmac.ts";
import { errorJson, json, logError } from "../_shared/http.ts";
import { scrubWebhookBody } from "../_shared/orders.ts";
import { normalizeShopDomain } from "../_shared/shop.ts";
import { processWebhook } from "../_shared/webhook_process.ts";

export interface WebhookDeps {
  db: BackendDb;
  secret: string | undefined;
  budgetMs?: number;   // processing budget inside Shopify's 5 s timeout
}

export async function handleWebhook(req: Request, deps: WebhookDeps): Promise<Response> {
  if (req.method !== "POST") return errorJson("method_not_allowed", 405);

  const raw = new Uint8Array(await req.arrayBuffer());
  if (!(await verifyShopifyWebhook(deps.secret, raw, req.headers.get("x-shopify-hmac-sha256")))) {
    return errorJson("unauthorized", 401);
  }

  const webhookId = (req.headers.get("x-shopify-webhook-id") ?? req.headers.get("x-shopify-event-id") ?? "").trim();
  const topic = (req.headers.get("x-shopify-topic") ?? "").trim();
  const shop = normalizeShopDomain(req.headers.get("x-shopify-shop-domain"));
  if (!webhookId || !topic || !shop) return errorJson("bad_request", 400);

  let body: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(new TextDecoder().decode(raw));
    if (parsed && typeof parsed === "object") body = parsed;
  } catch { /* keep empty */ }
  // WP10: order bodies are reduced to an allowlist and landing_site to our sp token BEFORE anything is stored
  // (HMAC was checked on the raw bytes above). The raw landing URL is never stored or logged.
  body = scrubWebhookBody(topic, body);

  const triggeredAt = parseTime(req.headers.get("x-shopify-triggered-at"));

  let state: "process" | "duplicate" | "in_progress";
  try {
    state = await deps.db.webhookReceive(webhookId, shop, topic, body, 30, triggeredAt);
  } catch (e) {
    logError("webhook receipt failed", e, { topic });
    return errorJson("receipt_failed", 500); // Shopify retries
  }
  if (state !== "process") return json({ ok: true, duplicate: true });

  const budget = deps.budgetMs ?? 3000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      processWebhook(deps.db, topic, shop, body, triggeredAt),
      new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error("budget_exceeded")), budget); }),
    ]);
    await deps.db.webhookFinish(webhookId, result);
  } catch (e) {
    logError("webhook processing failed", e, { topic });
    // Durably stored; jobs/webhook_retry reprocesses (max 10 attempts).
    await deps.db.webhookFinish(webhookId, "failed", (e as Error)?.message).catch(() => {});
  } finally {
    if (timer) clearTimeout(timer);
  }
  return json({ ok: true });
}

/** ISO time from a header, or null when absent or unparsable. */
export function parseTime(v: string | null): string | null {
  if (!v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}
