// Job email_reminders (SCOPE_U2 5.2): hourly. Hands out due reminders (fn_email_claim_batch applies every skip
// rule, the one-per-claim rule and the daily cap), renders text + HTML, sends through the configured provider
// with idempotency key "rem:<outbox id>", records the result (fn_email_finish). Also purges outbox rows older
// than 13 months. Refuses to use a real provider without the registered postal address (LEGAL_REVIEW D6).

import type { Rpc } from "../_shared/db.ts";
import { DEFAULT_FROM, EmailSendError, type EmailSender, type Env } from "../_shared/email.ts";
import { shopLink } from "../_shared/links.ts";
import { buildReminderEmail } from "../_shared/reminder_email.ts";
import { signUnsubToken } from "../_shared/unsub.ts";
import { logError } from "../_shared/http.ts";

export interface ReminderDeps {
  rpc: Rpc;
  sender: EmailSender;
  env: Env;
  now?: () => Date;
}

interface BatchRow {
  outbox_id: number | string;
  email: string | null;
  contact_hash: string | null;
  code: string | null;
  expires_at: string | Date | null;
  deal_title: string | null;
  brand_name: string | null;
  link_mode: string | null;
  link_host: string | null;
  ref_token: string | null;
  website: string | null;
}

export const BATCH_SIZE = 50;

export function apiBase(env: Env): string | null {
  const explicit = (env.PUBLIC_API_BASE ?? "").trim().replace(/\/+$/, "");
  if (explicit) return explicit;
  const url = (env.SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
  return url ? `${url}/functions/v1/api` : null;
}

export async function runEmailReminders(deps: ReminderDeps) {
  const { rpc, sender, env } = deps;
  let purged = 0;
  try {
    purged = Number(await rpc("fn_email_purge_outbox", {})) || 0;
  } catch (e) {
    logError("outbox purge failed", e);
  }
  const postal = (env.EMAIL_POSTAL_ADDRESS ?? "").trim() || null;
  if (sender.real && !postal) return { blocked: "postal_address_missing", purged };
  const secret = env.UNSUB_SECRET ?? "";
  if (!secret) return { blocked: "unsub_secret_missing", purged };
  const api = apiBase(env);
  if (!api) return { blocked: "api_base_missing", purged };
  const portal = (env.PORTAL_BASE ?? "https://www.shoperks.in").trim().replace(/\/+$/, "");
  const from = (env.EMAIL_FROM ?? "").trim() || DEFAULT_FROM;

  const rows = ((await rpc("fn_email_claim_batch", { p_limit: BATCH_SIZE })) ?? []) as BatchRow[];
  let sent = 0, failed = 0, skipped = 0;
  for (const r of rows) {
    const id = Number(r.outbox_id);
    if (!r.email || !r.contact_hash || !r.code || !r.expires_at) {
      await rpc("fn_email_finish", { p_outbox_id: id, p_status: "skipped", p_provider: sender.name, p_message_id: null, p_error: "incomplete" });
      skipped++;
      continue;
    }
    try {
      const token = await signUnsubToken(secret, r.contact_hash);
      const link = shopLink({ mode: r.link_mode, host: r.link_host, code: r.code, website: r.website, token: r.ref_token });
      const msg = buildReminderEmail({
        outboxId: id, to: r.email, from, brand: r.brand_name ?? "the brand", title: r.deal_title ?? "Your coupon",
        code: r.code, expiresAt: new Date(r.expires_at), now: deps.now?.(), shopUrl: link?.url ?? null,
        linkMode: link?.mode ?? "copy",
        unsubscribePageUrl: `${portal}/unsubscribe.html?t=${encodeURIComponent(token)}`,
        unsubscribeOneClickUrl: `${api}/unsubscribe?t=${encodeURIComponent(token)}`,
        postalAddress: postal,
      });
      const res = await sender.send(msg);
      await rpc("fn_email_finish", { p_outbox_id: id, p_status: "sent", p_provider: res.provider, p_message_id: res.id, p_error: null });
      sent++;
    } catch (e) {
      const retryable = !(e instanceof EmailSendError) || e.retryable;
      logError("reminder send failed", e, { outboxId: id });
      await rpc("fn_email_finish", {
        p_outbox_id: id, p_status: retryable ? "failed" : "skipped", p_provider: sender.name, p_message_id: null,
        p_error: retryable ? (e as Error).message : "provider_rejected",
      }).catch(() => {});
      if (retryable) failed++; else skipped++;
    }
  }
  return { picked: rows.length, sent, failed, skipped, purged, provider: sender.name };
}
