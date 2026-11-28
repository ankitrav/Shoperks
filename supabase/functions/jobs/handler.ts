// Edge function `jobs` (SCOPE 6.4): POST /jobs/<name> with header x-jobs-secret.
// Called by pg_cron through pg_net (migration 007). U1 jobs: token_keepalive, webhook_retry.

import type { BackendDb } from "../_shared/db.ts";
import { timingSafeEqual } from "../_shared/hmac.ts";
import { errorJson, json, logError, subPath } from "../_shared/http.ts";
import type { TokenService } from "../_shared/tokens.ts";
import { processWebhook } from "../_shared/webhook_process.ts";

export interface JobsDeps {
  db: BackendDb;
  jobsSecret: string | undefined;
  tokens: () => Promise<TokenService>;   // lazy: webhook_retry does not need the encryption key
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
