// Update 1 admin endpoints (SCOPE 6.1, WP4 + WP6): onboarding, categories, host settings,
// host brands, metrics. Registered into `routes` by handler.ts.
//
// Contract: the admin UI client (admin-app/src/api/types.ts, docs/v2/ui/README.md). Where the UI and
// SCOPE differ the UI shape wins unless it breaks a SCOPE rule; choices are listed in docs/v2/TESTING.md.
//
// Rule consistency: /host/brands computes visible + reason with hostBrandList() from
// api/lib/selection.ts, the same pure module (and the same SQL candidate query, fn_host_context) that
// /offers uses for buyers. The dashboard can therefore never disagree with what buyers get.

import { errorJson, json, logError } from "../_shared/http.ts";
import { MisconfiguredEnvError } from "../_shared/env.ts";
import { setConfigMetafield } from "../_shared/metafield.ts";
import { getMetrics } from "../api/lib/metrics.ts";
import { type HostBrandContext, hostBrandList } from "../api/lib/selection.ts";
import type { AdminContext, Route } from "./handler.ts";

type Json = Record<string, unknown>;

const SETTINGS_KEYS = ["offersEnabled", "allowSameCategory", "approvalMode", "maxOffers", "blockedCategories"] as const;
const CODE_RE = /^[a-z_]{2,40}$/;

async function rpcJson(ctx: AdminContext, fn: string, args: Json): Promise<Json> {
  const v = await ctx.deps.db.rpc(fn, args);
  return (typeof v === "string" ? JSON.parse(v) : v) as Json;
}

async function readBody(ctx: AdminContext): Promise<Json | null> {
  try {
    return await ctx.body();
  } catch {
    return null;
  }
}

/** Validates a partial HostSettings body. Returns the clean patch or an error code. */
export function validateSettingsPatch(body: Json): { patch: Json } | { error: string } {
  const patch: Json = {};
  for (const k of Object.keys(body)) {
    if (!(SETTINGS_KEYS as readonly string[]).includes(k)) return { error: "invalid_field" };
  }
  for (const k of ["offersEnabled", "allowSameCategory"] as const) {
    if (k in body) {
      if (typeof body[k] !== "boolean") return { error: `invalid_${k === "offersEnabled" ? "offers_enabled" : "allow_same_category"}` };
      patch[k] = body[k];
    }
  }
  if ("approvalMode" in body) {
    if (body.approvalMode !== "auto" && body.approvalMode !== "manual") return { error: "invalid_approval_mode" };
    patch.approvalMode = body.approvalMode;
  }
  if ("maxOffers" in body) {
    const n = body.maxOffers;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 5) return { error: "invalid_max_offers" };
    patch.maxOffers = n;
  }
  if ("blockedCategories" in body) {
    const c = body.blockedCategories;
    if (!Array.isArray(c) || c.length > 27 || !c.every((x) => typeof x === "string" && CODE_RE.test(x))) {
      return { error: "invalid_categories" };
    }
    patch.blockedCategories = [...new Set(c as string[])];
  }
  return { patch };
}

function publicSettings(s: Json): Json {
  const { shopGid: _gid, ...rest } = s;
  return rest;
}

async function shopGid(ctx: AdminContext, stored: unknown): Promise<string> {
  if (typeof stored === "string" && stored) return stored;
  // Profile not stored yet (bootstrap could not reach Shopify): ask once.
  const d = await ctx.graphql<{ shop: { id: string } }>("query ShopId { shop { id } }");
  return d.shop.id;
}

// ---------------------------------------------------------------------------------------------
// Banner on/off (review H1). The Thank You banner is strictly opt-in: it renders only when the
// $app:shoperks/config metafield says {"enabled":true}. That is written only while the shop is live
// (category saved, offers on, installed), and {"enabled":false} otherwise. A missing metafield (every
// v1 install until its merchant opens the new admin) means hidden.
// ---------------------------------------------------------------------------------------------
export interface BannerState {
  live: boolean;
  hasCategories: boolean;
  offersEnabled: boolean;
  /** Manual approval is on and no brand is allowed yet: hidden until the merchant allows one (migration 023). */
  needsApproval?: boolean;
  shopGid: string | null;
  needsSync: boolean;
}

export async function bannerState(ctx: AdminContext): Promise<BannerState> {
  return (await rpcJson(ctx, "fn_banner_state", { p_shop_id: ctx.shopId })) as unknown as BannerState;
}

/** Writes the metafield (throws on failure) and records what was written. */
export async function writeBanner(ctx: AdminContext, enabled: boolean, gid: string | null): Promise<void> {
  await setConfigMetafield(ctx.graphql, await shopGid(ctx, gid), enabled, ctx.deps.env ?? "prod");
  await ctx.deps.db.rpc("fn_banner_synced", { p_shop_id: ctx.shopId, p_enabled: enabled });
}

/**
 * Best effort: makes the metafield match the shop's live state when it may differ (state changed, never
 * written, reinstall, or older than a day). Used by /bootstrap and onboarding; never throws.
 * Returns the live state.
 */
export async function syncBanner(ctx: AdminContext, force = false): Promise<boolean | null> {
  try {
    const st = await bannerState(ctx);
    if (!st) return null;
    if (force || st.needsSync) await writeBanner(ctx, st.live, st.shopGid);
    return st.live;
  } catch (e) {
    if (e instanceof MisconfiguredEnvError) throw e; // 500 misconfigured_env, never silently skipped
    logError("banner metafield sync failed", e, { shopId: ctx.shopId });
    return null;
  }
}

async function loadBrands(ctx: AdminContext) {
  const c = (await rpcJson(ctx, "fn_host_brand_context", { p_shop_id: ctx.shopId })) as unknown as HostBrandContext;
  return hostBrandList(c);
}

function metafieldError(e: unknown): Response {
  return e instanceof MisconfiguredEnvError ? errorJson("misconfigured_env", 500) : errorJson("metafield_failed", 502);
}

export const hostRoutes: Record<string, Route> = {
  "GET /categories": async (ctx) => {
    const list = await ctx.deps.db.rpc("fn_categories", {});
    // Same list for every shop; the SPA also caches it in memory.
    return json(list, 200, { "Cache-Control": "private, max-age=86400" });
  },

  "POST /onboarding/category": async (ctx) => {
    const body = await readBody(ctx);
    const cats = body?.categories;
    if (!Array.isArray(cats) || cats.length < 1 || cats.length > 3 ||
        !cats.every((x) => typeof x === "string" && CODE_RE.test(x))) {
      return errorJson("invalid_categories", 400);
    }
    const r = await rpcJson(ctx, "fn_onboarding_set_categories", { p_shop_id: ctx.shopId, p_categories: cats });
    if (r.error) return errorJson(String(r.error), 400);
    // First category saved (and offers on): the shop goes live, so the banner may now show. If the write
    // fails the banner stays hidden (safe) and the next /bootstrap (polled every 5 s in onboarding) retries.
    await syncBanner(ctx);
    return json({ ok: true, step: r.step });
  },

  "POST /onboarding/complete": async (ctx) => {
    const r = await rpcJson(ctx, "fn_onboarding_complete", { p_shop_id: ctx.shopId });
    return json({ ok: true, step: r.step });
  },

  "GET /host/settings": async (ctx) => {
    return json(publicSettings(await rpcJson(ctx, "fn_host_settings_get", { p_shop_id: ctx.shopId })));
  },

  "PUT /host/settings": async (ctx) => {
    const body = await readBody(ctx);
    if (!body) return errorJson("invalid_body", 400);
    const v = validateSettingsPatch(body);
    if ("error" in v) return errorJson(v.error, 400);
    const current = await rpcJson(ctx, "fn_host_settings_get", { p_shop_id: ctx.shopId });
    if (!("offersEnabled" in v.patch)) {
      const r = await rpcJson(ctx, "fn_host_settings_put", { p_shop_id: ctx.shopId, p_patch: v.patch });
      if (r.error) return errorJson(String(r.error), 400);
      // Approval mode decides whether a host with no allowed brand is live (migration 023): best-effort
      // resync so switching to manual hides the banner and switching back shows it again.
      if ("approvalMode" in v.patch) await syncBanner(ctx);
      return json(publicSettings(r));
    }
    // On/off reaches the banner only through the $app:shoperks/config metafield (the extension has no
    // network access). The order of the two writes keeps the safe side: the banner may be hidden while
    // offers are on, never shown while offers are off.
    //   off: metafield {"enabled":false} FIRST; if that fails, 502 and nothing is saved.
    //   on:  save FIRST, then {"enabled": live} (false while there is no category); if the metafield
    //        fails, the patch is reverted and the answer is 502, so the UI reverts its optimistic toggle.
    // The metafield is written even when the value looks unchanged, so a past drift heals (review L7).
    const turnOn = v.patch.offersEnabled === true;
    if (!turnOn) {
      try {
        await writeBanner(ctx, false, current.shopGid as string | null);
      } catch (e) {
        logError("metafield write failed", e, { shopId: ctx.shopId });
        return metafieldError(e);
      }
    }
    const r = await rpcJson(ctx, "fn_host_settings_put", { p_shop_id: ctx.shopId, p_patch: v.patch });
    if (r.error) return errorJson(String(r.error), 400);
    if (turnOn) {
      const st = await bannerState(ctx);
      try {
        await writeBanner(ctx, st.live, st.shopGid ?? (current.shopGid as string | null));
      } catch (e) {
        logError("metafield write failed", e, { shopId: ctx.shopId });
        const revert: Json = {};
        for (const k of Object.keys(v.patch)) revert[k] = current[k];
        await rpcJson(ctx, "fn_host_settings_put", { p_shop_id: ctx.shopId, p_patch: revert });
        return metafieldError(e);
      }
    }
    return json(publicSettings(r));
  },

  "GET /host/brands": async (ctx) => {
    const filter = ctx.url.searchParams.get("filter") || "all";
    if (!["all", "allowed", "blocked", "same_category"].includes(filter)) return errorJson("invalid_filter", 400);
    let list = await loadBrands(ctx);
    if (filter === "allowed") list = list.filter((b) => b.rule === "allow");
    if (filter === "blocked") list = list.filter((b) => b.rule === "block");
    if (filter === "same_category") list = list.filter((b) => b.sameCategory);
    return json(list);
  },

  "PUT /host/brands/:brandId": async (ctx, params) => {
    if (!/^\d{1,15}$/.test(params.brandId)) return errorJson("brand_not_found", 404);
    const body = await readBody(ctx);
    if (!body || !("rule" in body)) return errorJson("invalid_body", 400);
    const rule = body.rule;
    if (rule !== "allow" && rule !== "block" && rule !== null) return errorJson("invalid_rule", 400);
    // Only brands this host can see in its list can get a rule (no probing of pending or private brands).
    if (!(await loadBrands(ctx)).some((b) => b.brandId === params.brandId)) return errorJson("brand_not_found", 404);
    await ctx.deps.db.rpc("fn_host_brand_rule_set", { p_shop_id: ctx.shopId, p_brand_id: Number(params.brandId), p_rule: rule });
    // In manual mode the first Allow makes the shop live and removing the last one hides the banner
    // (migration 023). Best effort: /bootstrap retries if the metafield write fails.
    await syncBanner(ctx);
    const after = (await loadBrands(ctx)).find((b) => b.brandId === params.brandId);
    return json({ brandId: params.brandId, rule, visible: after?.visible ?? false, ...(after?.reason ? { reason: after.reason } : {}) });
  },

  "GET /metrics": async (ctx) => {
    // role=advertiser (WP11): getMetrics answers 403 advertiser_not_enabled until Publish offers is on.
    const r = await getMetrics(ctx.deps.db.rpc, ctx.shopId, ctx.url.searchParams);
    return json(r.body, r.status);
  },
};
