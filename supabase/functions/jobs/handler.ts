// Edge function `jobs` (SCOPE 6.4): POST /jobs/<name> with header x-jobs-secret.
// Called by pg_cron through pg_net (migration 007). U1 jobs: token_keepalive, webhook_retry.
// U2 (WP9, WP10): code_pool_refill (jobs/code_pool.ts), reconcile_orders (jobs/reconcile.ts).
// U2 (WP18, WP19): discount_link_probe, email_reminders.

import type { BackendDb } from "../_shared/db.ts";
import { timingSafeEqual } from "../_shared/hmac.ts";
import { errorJson, json, logError, subPath } from "../_shared/http.ts";
import { ShopifyClient } from "../_shared/shopify.ts";
import { type FetchFn, parseScopes, type TokenService } from "../_shared/tokens.ts";
import { processWebhook } from "../_shared/webhook_process.ts";
import { runCodePoolRefill } from "./code_pool.ts";
import { runReconcile } from "./reconcile.ts";
import { type EmailSender, type Env, senderFromEnv } from "../_shared/email.ts";
import { runDiscountLinkProbe } from "./discount_link_probe.ts";
import { runEmailReminders } from "./email_reminders.ts";

export interface JobsDeps {
  db: BackendDb;
  jobsSecret: string | undefined;
  tokens: () => Promise<TokenService>;   // lazy: webhook_retry does not need the encryption key
  fetch?: FetchFn;                        // Shopify GraphQL (tests pass recorded fixtures) and the discount link probe
  sleep?: (ms: number) => Promise<void>;
  // U2 (WP18, WP19). Optional so U1 callers and tests stay unchanged.
  env?: Env;                             // EMAIL_*, UNSUB_SECRET, PUBLIC_API_BASE, PORTAL_BASE, SUPABASE_URL
  email?: () => EmailSender;             // default: senderFromEnv(env) (mock unless EMAIL_PROVIDER says otherwise)
}

/** GraphQL client for a shop whose stored token carries `scope` (null otherwise). */
export function shopClientFactory(deps: JobsDeps, scope: string) {
  return async (shop: string, shopId: number): Promise<ShopifyClient | null> => {
    const t = await (await deps.tokens()).getAccessToken(shop, shopId);
    if (!parseScopes(t.scopes).has(scope)) return null;
    return new ShopifyClient(shop, t.accessToken, { fetch: deps.fetch, sleep: deps.sleep });
  };
}

type Job = (deps: JobsDeps) => Promise<Record<string, unknown>>;

export const JOBS: Record<string, Job> = {
  async token_keepalive(deps) {
    const due = await deps.db.tokensForKeepalive(60, 100);
    let refreshed = 0, failed = 0;
    const tokens = due.length ? await deps.tokens() : null;
    for (const s of due) {
      try {
        await tokens!.refreshNow(s.shopDomain, s.shopId);
        refreshed++;
      } catch (e) {
        failed++;
        logError("keepalive refresh failed", e, { shopId: s.shopId });
      }
    }
    return { due: due.length, refreshed, failed };
  },

  async webhook_retry(deps) {
    const batch = await deps.db.webhookRetryClaim(20);
    let processed = 0, ignored = 0, failed = 0;
    for (const w of batch) {
      try {
        const r = await processWebhook(deps.db, w.topic, w.shopDomain, w.body, w.triggeredAt);
        await deps.db.webhookFinish(w.webhookId, r);
        if (r === "processed") processed++; else ignored++;
      } catch (e) {
        failed++;
        logError("webhook retry failed", e, { topic: w.topic });
        await deps.db.webhookFinish(w.webhookId, "failed", (e as Error)?.message).catch(() => {});
      }
    }
    return { claimed: batch.length, processed, ignored, failed };
  },

  async code_pool_refill(deps) {
    return await runCodePoolRefill({
      rpc: deps.db.rpc, client: shopClientFactory(deps, "write_discounts"),
      log: (m, x) => logError(m, null, x),
    });
  },

  async reconcile_orders(deps) {
    return await runReconcile({
      rpc: deps.db.rpc, client: shopClientFactory(deps, "read_orders"),
      log: (m, x) => logError(m, null, x),
    });
  },

  // WP18: daily discount link probe (auto-apply links vs plain link + copy code).
  async discount_link_probe(deps) {
    const r = await runDiscountLinkProbe({ rpc: deps.db.rpc, fetch: deps.fetch });
    return { checked: r.checked, auto: r.auto, copy: r.copy };
  },

  // WP19: hourly expiry reminders (one per consenting claim).
  async email_reminders(deps) {
    const env = deps.env ?? {};
    return await runEmailReminders({ rpc: deps.db.rpc, env, sender: deps.email ? deps.email() : senderFromEnv(env) });
  },
};

export async function handleJobs(req: Request, deps: JobsDeps): Promise<Response> {
  if (req.method !== "POST") return errorJson("method_not_allowed", 405);
  const given = req.headers.get("x-jobs-secret") ?? "";
  if (!deps.jobsSecret || !given || !timingSafeEqual(given, deps.jobsSecret)) return errorJson("unauthorized", 401);

  const name = subPath(new URL(req.url).pathname, "jobs").slice(1);
  const job = Object.hasOwn(JOBS, name) ? JOBS[name] : undefined;
  if (!job) return errorJson("unknown_job", 404);
  try {
    return json({ ok: true, job: name, ...(await job(deps)) });
  } catch (e) {
    logError("job failed", e, { job: name });
    return errorJson("job_failed", 500);
  }
}
