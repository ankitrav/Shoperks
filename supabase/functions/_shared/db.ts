// Typed access to the service_role-only RPCs of migration 008.
// The edge functions pass an Rpc built from supabase-js (supabaseRpc); tests pass one built on
// node-postgres. Values are normalised because PostgREST returns ISO strings and numbers while
// node-postgres returns Date objects and bigint strings.

export type Rpc = (fn: string, args: Record<string, unknown>) => Promise<unknown>;

// deno-lint-ignore no-explicit-any
export function supabaseRpc(client: any): Rpc {
  return async (fn, args) => {
    const { data, error } = await client.rpc(fn, args);
    if (error) throw new Error(`rpc ${fn} failed: ${error.message ?? error.code ?? "unknown"}`);
    return data;
  };
}

export interface EncryptedToken {
  shopId: number;
  accessEnc: string;
  accessExpiresAt: Date;
  refreshEnc: string;
  refreshExpiresAt: Date;
  scopes: string;
}

export interface WebhookRow {
  webhookId: string;
  shopDomain: string;
  topic: string;
  body: Record<string, unknown>;
  attempts: number;
  triggeredAt: string | null;
}

type Row = Record<string, unknown>;

function rows(data: unknown): Row[] {
  if (data == null) return [];
  return (Array.isArray(data) ? data : [data]) as Row[];
}

const num = (v: unknown) => (v == null ? null : Number(v));
const date = (v: unknown) => new Date(v as string);

export class BackendDb {
  rpc: Rpc;
  constructor(rpc: Rpc) {
    this.rpc = rpc;
  }

  // ---- tokens
  async getToken(shopId: number, touch = true): Promise<EncryptedToken | null> {
    const r = rows(await this.rpc("fn_shop_token_get", { p_shop_id: shopId, p_touch: touch }))[0];
    if (!r) return null;
    return {
      shopId: Number(r.shop_id),
      accessEnc: String(r.access_token_enc),
      accessExpiresAt: date(r.access_expires_at),
      refreshEnc: String(r.refresh_token_enc),
      refreshExpiresAt: date(r.refresh_expires_at),
      scopes: String(r.scopes ?? ""),
    };
  }

  async putToken(t: EncryptedToken): Promise<void> {
    await this.rpc("fn_shop_token_put", {
      p_shop_id: t.shopId,
      p_access_enc: t.accessEnc,
      p_access_expires_at: t.accessExpiresAt.toISOString(),
      p_refresh_enc: t.refreshEnc,
      p_refresh_expires_at: t.refreshExpiresAt.toISOString(),
      p_scopes: t.scopes,
    });
  }

  async lease(shopId: number, seconds: number, holder: string): Promise<boolean> {
    const v = await this.rpc("fn_shop_token_lease", { p_shop_id: shopId, p_seconds: seconds, p_holder: holder });
    return v === true;
  }

  async release(shopId: number): Promise<void> {
    await this.rpc("fn_shop_token_release", { p_shop_id: shopId });
  }

  async deleteToken(shopId: number): Promise<void> {
    await this.rpc("fn_shop_token_delete", { p_shop_id: shopId });
  }

  async tokensForKeepalive(unusedDays = 60, limit = 100): Promise<{ shopId: number; shopDomain: string }[]> {
    return rows(await this.rpc("fn_tokens_for_keepalive", { p_unused_days: unusedDays, p_limit: limit }))
      .map((r) => ({ shopId: Number(r.shop_id), shopDomain: String(r.shop_domain) }));
  }

  // ---- shop lifecycle
  async sessionUpsert(shop: string): Promise<{ shopId: number; reinstalled: boolean; hasProfile: boolean }> {
    const r = rows(await this.rpc("fn_shop_session_upsert", { p_shop_domain: shop }))[0];
    if (!r) throw new Error("session upsert returned nothing");
    return { shopId: Number(r.shop_id), reinstalled: r.reinstalled === true, hasProfile: r.has_profile === true };
  }

  async setProfile(shopId: number, p: { gid: string; name: string; currency: string; timezone: string; isDevStore: boolean }): Promise<void> {
    await this.rpc("fn_shop_profile_set", {
      p_shop_id: shopId, p_gid: p.gid, p_name: p.name, p_currency: p.currency, p_timezone: p.timezone,
      p_is_dev_store: p.isDevStore,
    });
  }

  /** triggeredAt: when Shopify says it happened; a stale receipt (before a reinstall or admin open) is ignored (null). */
  async shopUninstalled(shop: string, triggeredAt?: string | null): Promise<number | null> {
    return num(await this.rpc("fn_shop_uninstalled", { p_shop_domain: shop, p_triggered_at: triggeredAt ?? null }));
  }

  async scopesUpdate(shop: string, scopes: string): Promise<number | null> {
    return num(await this.rpc("fn_shop_scopes_update", { p_shop_domain: shop, p_scopes: scopes }));
  }

  async hostStatus(shop: string): Promise<{ status: "ok" | "host_unknown" | "host_disabled"; shopId: number | null }> {
    const r = rows(await this.rpc("fn_host_status", { p_shop_domain: shop }))[0] ?? {};
    return { status: (r.status as "ok") ?? "host_unknown", shopId: num(r.shop_id) };
  }

  async adminBootstrap(shopId: number): Promise<Record<string, unknown>> {
    const v = await this.rpc("fn_admin_bootstrap", { p_shop_id: shopId });
    return (typeof v === "string" ? JSON.parse(v) : v) as Record<string, unknown>;
  }

  // ---- webhooks
  async webhookReceive(id: string, shop: string, topic: string, body: unknown, leaseSeconds = 30, triggeredAt: string | null = null):
    Promise<"process" | "duplicate" | "in_progress"> {
    return await this.rpc("fn_webhook_receive", {
      p_webhook_id: id, p_shop_domain: shop, p_topic: topic, p_body: body, p_lease_seconds: leaseSeconds,
      p_triggered_at: triggeredAt,
    }) as "process";
  }

  async webhookFinish(id: string, status: "processed" | "ignored" | "failed", error?: string): Promise<void> {
    await this.rpc("fn_webhook_finish", { p_webhook_id: id, p_status: status, p_error: error ?? null });
  }

  async webhookRetryClaim(limit = 20): Promise<WebhookRow[]> {
    return rows(await this.rpc("fn_webhook_retry_claim", { p_limit: limit })).map((r) => ({
      webhookId: String(r.webhook_id),
      shopDomain: String(r.shop_domain),
      topic: String(r.topic),
      body: (r.body ?? {}) as Record<string, unknown>,
      attempts: Number(r.attempts),
      triggeredAt: r.triggered_at == null ? null : new Date(r.triggered_at as string).toISOString(),
    }));
  }

  // ---- compliance
  async gdprLog(topic: string, shop: string, payload: unknown): Promise<number> {
    return Number(await this.rpc("fn_gdpr_log", { p_topic: topic, p_shop_domain: shop, p_payload: payload }));
  }

  async gdprProcessed(id: number): Promise<void> {
    await this.rpc("fn_gdpr_processed", { p_id: id });
  }

  /** Claims of this shop only (review L1); pids = portal order ids of orders_to_redact. */
  async customerRedact(shop: string, email: string, contactHash: string, pids: string[] = []): Promise<number> {
    return Number(await this.rpc("fn_customer_redact", {
      p_shop_domain: shop, p_email: email, p_contact_hash: contactHash, p_pids: pids,
    }));
  }

  async shopRedact(shop: string): Promise<Record<string, unknown>> {
    return (await this.rpc("fn_shop_redact", { p_shop_domain: shop })) as Record<string, unknown>;
  }
}
