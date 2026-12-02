// Update 2 admin endpoints for the advertiser role ("Publish offers", WP8; SCOPE_U2 3.3 and 10.2, SCOPE 6.1, 7.3)
// plus the legal endpoints shared with hosts. Registered into `routes` by handler.ts.
//
//   GET  /legal/current                 current merchant texts [{doc, version, url, sha256, accepted}]
//   POST /host/terms                    {version} -> {doc:"host_terms", version, acceptedAt}
//   GET  /advertiser/state              everything the advertiser screens need in one read
//   POST /advertiser/enable             {acceptTerms:{version}, learningConsent:{version}|null}
//   POST /advertiser/scopes/refresh     after shopify.scopes.request: re-read granted scopes by token exchange
//   GET  /advertiser/consent            {terms, learning}: {active, version, acceptedAt}
//   PUT  /advertiser/consent            {learning:true, version} | {learning:false}
//   GET  /advertiser/brand, PUT /advertiser/brand
//   POST /advertiser/brand/link-check   re-runs the discount link probe now -> {mode, host, checkedAt}
//   GET  /advertiser/guidance?category= founder-entered rows from public sources only
//   GET  /advertiser/offers, POST /advertiser/offers, PATCH /advertiser/offers/:id
//   POST /advertiser/offers/:id/pause | /resume | /end
//
// Who accepted: the Shopify staff user id from the ID token `sub` (AdminContext.userId). Never a name or email.
// Nothing here calls Shopify except the shop's primary domain read (no scope) and the token exchange helper.

import { errorJson, json, logError } from "../_shared/http.ts";
import { missingScopes } from "../_shared/tokens.ts";
import { runDiscountLinkProbe } from "../jobs/discount_link_probe.ts";
import type { AdminContext, Route } from "./handler.ts";

type Json = Record<string, unknown>;

export const VERSION_RE = /^\d{4}-\d{2}-\d{2}(\.\d+)?$/;
const CODE_RE = /^[a-z_]{2,40}$/;
const PREFIX_RE = /^[A-Z0-9]{2,6}$/;
const EMAIL_RE = /^[^\s@<>()",;:]{1,64}@[a-z0-9.-]{1,189}\.[a-z]{2,24}$/i;
const DOMAIN_RE = /^[a-z0-9][a-z0-9.-]{1,252}\.[a-z]{2,}$/;
const HOST_RE = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const DAY_MS = 86_400_000;

export const DISCOUNT_SCOPE = "write_discounts";
export const GUIDANCE_LABEL = "Guidance from public sources, not from Shoperks or store data";
export const GUIDANCE_GENERIC =
  "Most first-order offers are a clear percentage off or a round amount off. Make sure the minimum spend fits a normal order in your store.";

// Error code -> HTTP status for errors returned by the SQL functions.
const STATUS: Record<string, number> = {
  terms_required: 400, unknown_version: 400, brand_incomplete: 400, invalid_categories: 400, invalid_ends_at: 400,
  website_not_own_domain: 400,
  invalid_discount_value: 400, max_claims_below_claimed: 400, invalid_action: 400,
  user_required: 403, advertiser_not_enabled: 403, brand_not_allowed: 403, shop_unknown: 403,
  offer_not_found: 404, brand_not_found: 404,
  brand_required: 409, name_taken: 409, offer_replaced: 409, offer_ended: 409, invalid_transition: 409, currency_unknown: 409,
};

function fail(r: Json): Response {
  const code = String(r.error);
  const extra = r.replacedById ? { replacedById: r.replacedById } : {};
  return json({ error: code, ...extra }, STATUS[code] ?? 400);
}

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

const isStr = (v: unknown): v is string => typeof v === "string";
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isInt = (v: unknown): v is number => isNum(v) && Number.isInteger(v);
const twoDecimals = (n: number) => Math.round(n * 100) === n * 100;

function httpsUrl(v: string, max: number): boolean {
  if (v.length > max || CONTROL_RE.test(v)) return false;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && HOST_RE.test(u.hostname) && !u.username && !u.password;
  } catch {
    return false;
  }
}

function text(v: unknown, min: number, max: number): string | null {
  if (!isStr(v)) return null;
  const t = v.trim().replace(/\s+/g, " ");
  if (t.length < min || t.length > max || CONTROL_RE.test(t)) return null;
  return t;
}

// ------------------------------------------------------------------------------------------- validators
export function validateEnable(body: Json): { terms: string; learning: string | null } | { error: string } {
  const t = body.acceptTerms as Json | undefined;
  if (!t || typeof t !== "object" || !isStr(t.version)) return { error: "terms_required" };
  if (!VERSION_RE.test(t.version)) return { error: "unknown_version" };
  const l = body.learningConsent;
  if (l === undefined || l === null) return { terms: t.version, learning: null };
  if (typeof l !== "object" || !isStr((l as Json).version) || !VERSION_RE.test((l as Json).version as string)) {
    return { error: "unknown_version" };
  }
  return { terms: t.version, learning: (l as Json).version as string };
}

const BRAND_KEYS = ["name", "tagline", "logo", "website", "supportEmail", "categories", "discountLinkForceCopy"];

/** Validates a brand body (partial). Returns the clean patch or an error code. Creation needs name, website, categories. */
export function validateBrand(body: Json, create: boolean): { patch: Json } | { error: string } {
  const patch: Json = {};
  for (const k of Object.keys(body)) if (!BRAND_KEYS.includes(k)) return { error: "invalid_field" };
  if ("name" in body) {
    const n = text(body.name, 2, 60);
    if (n === null) return { error: "invalid_name" };
    patch.name = n;
  }
  if ("tagline" in body) {
    const t = body.tagline === null ? "" : text(body.tagline, 0, 80);
    if (t === null) return { error: "invalid_tagline" };
    patch.tagline = t;
  }
  if ("logo" in body) {
    const v = body.logo === null ? "" : body.logo;
    if (!isStr(v) || (v !== "" && !httpsUrl(v.trim(), 500))) return { error: "invalid_logo" };
    patch.logo = v.trim();
  }
  if ("website" in body) {
    if (!isStr(body.website) || !httpsUrl(body.website.trim(), 300)) return { error: "invalid_website" };
    patch.website = body.website.trim();
  }
  if ("supportEmail" in body) {
    const v = body.supportEmail === null ? "" : body.supportEmail;
    if (!isStr(v) || (v.trim() !== "" && (v.trim().length > 254 || !EMAIL_RE.test(v.trim())))) return { error: "invalid_support_email" };
    patch.supportEmail = v.trim();
  }
  if ("categories" in body) {
    const c = body.categories;
    if (!Array.isArray(c) || c.length < 1 || c.length > 3 || !c.every((x) => isStr(x) && CODE_RE.test(x))) {
      return { error: "invalid_categories" };
    }
    patch.categories = [...new Set(c as string[])];
  }
  if ("discountLinkForceCopy" in body) {
    if (typeof body.discountLinkForceCopy !== "boolean") return { error: "invalid_discount_link_force_copy" };
    patch.discountLinkForceCopy = body.discountLinkForceCopy;
  }
  if (create && !(patch.name && patch.website && patch.categories)) return { error: "brand_incomplete" };
  return { patch };
}

const OFFER_KEYS = ["title", "description", "image", "discountType", "discountValue", "redeemMinSubtotal",
  "showMinHostOrder", "endsAt", "validityDays", "maxClaims", "codePrefix", "combinesWith", "liftTest"];
const COMBINES_KEYS = ["orderDiscounts", "productDiscounts", "shippingDiscounts"];

export const OFFER_DEFAULTS = { validityDays: 21, liftTest: true, redeemMinSubtotal: 0, showMinHostOrder: 0, maxClaims: 200 };

/**
 * Validates an offer body. create: all required fields, defaults filled (validityDays 21, liftTest on).
 * patch: any subset. startsAt and validTill are refused: offers start now and each buyer's expiry comes from its
 * cohort (SCOPE_U2 3.3, 3.4).
 */
export function validateOffer(body: Json, create: boolean, nowMs = Date.now()): { offer: Json } | { error: string } {
  const o: Json = {};
  for (const k of Object.keys(body)) if (!OFFER_KEYS.includes(k)) return { error: "invalid_field" };
  if ("title" in body) {
    const t = text(body.title, 3, 40);
    if (t === null) return { error: "invalid_title" };
    o.title = t;
  }
  if ("description" in body) {
    const d = body.description === null ? "" : text(body.description, 0, 200);
    if (d === null) return { error: "invalid_description" };
    o.description = d;
  }
  if ("image" in body) {
    const v = body.image === null ? "" : body.image;
    if (!isStr(v) || (v !== "" && !httpsUrl(v.trim(), 500))) return { error: "invalid_image" };
    o.image = v.trim();
  }
  if ("discountType" in body) {
    if (body.discountType !== "percentage" && body.discountType !== "fixed_amount") return { error: "invalid_discount_type" };
    o.discountType = body.discountType;
  }
  if ("discountValue" in body) {
    const v = body.discountValue;
    if (!isNum(v) || v <= 0 || v > 1_000_000 || !twoDecimals(v)) return { error: "invalid_discount_value" };
    // Percent range is checked here when the type is in the same body, and again in SQL against the stored type.
    if (o.discountType === "percentage" && (v < 1 || v > 90)) return { error: "invalid_discount_value" };
    o.discountValue = v;
  }
  if ("redeemMinSubtotal" in body) {
    const v = body.redeemMinSubtotal;
    if (!isNum(v) || v < 0 || v > 10_000_000 || !twoDecimals(v)) return { error: "invalid_min_subtotal" };
    o.redeemMinSubtotal = v;
  }
  if ("showMinHostOrder" in body) {
    const v = body.showMinHostOrder;
    if (!isInt(v) || v < 0 || v > 10_000_000) return { error: "invalid_min_host_order" };
    o.showMinHostOrder = v;
  }
  if ("endsAt" in body) {
    const v = body.endsAt;
    const t = isStr(v) && /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2}))?$/.test(v) ? Date.parse(v.length === 10 ? v + "T23:59:59Z" : v) : NaN;
    if (!Number.isFinite(t) || t <= nowMs + DAY_MS || t > nowMs + 366 * DAY_MS) return { error: "invalid_ends_at" };
    o.endsAt = new Date(t).toISOString();
  }
  if ("validityDays" in body) {
    const v = body.validityDays;
    if (!isInt(v) || v < 14 || v > 30) return { error: "invalid_validity_days" };
    o.validityDays = v;
  }
  if ("maxClaims" in body) {
    const v = body.maxClaims;
    if (!isInt(v) || v < 1 || v > 100_000) return { error: "invalid_max_claims" };
    o.maxClaims = v;
  }
  if ("codePrefix" in body) {
    const v = body.codePrefix;
    if (v === null || v === "") o.codePrefix = "";
    else if (isStr(v) && PREFIX_RE.test(v.trim().toUpperCase())) o.codePrefix = v.trim().toUpperCase();
    else return { error: "invalid_code_prefix" };
  }
  if ("combinesWith" in body) {
    const c = body.combinesWith as Json;
    if (!c || typeof c !== "object" || Array.isArray(c) || Object.keys(c).length !== 3 ||
        !COMBINES_KEYS.every((k) => typeof c[k] === "boolean")) {
      return { error: "invalid_combines_with" };
    }
    o.combinesWith = { orderDiscounts: c.orderDiscounts, productDiscounts: c.productDiscounts, shippingDiscounts: c.shippingDiscounts };
  }
  if ("liftTest" in body) {
    if (typeof body.liftTest !== "boolean") return { error: "invalid_lift_test" };
    o.liftTest = body.liftTest;
  }
  if (create) {
    for (const k of ["title", "discountType", "discountValue", "endsAt"]) if (!(k in o)) return { error: `missing_${k}` };
    for (const [k, v] of Object.entries(OFFER_DEFAULTS)) if (!(k in o)) o[k] = v;
  } else if (Object.keys(o).length === 0) {
    return { error: "invalid_body" };
  }
  return { offer: o };
}

/** Plain arithmetic shown next to the value field (SCOPE_U2 4.3): no data involved. */
export function exampleSaving(type: string, value: number, orderAmount = 1000): number {
  const off = type === "percentage" ? (orderAmount * value) / 100 : value;
  return Math.round(Math.min(off, orderAmount) * 100) / 100;
}

// ------------------------------------------------------------------------------------------- helpers
function userOr403(ctx: AdminContext): string | Response {
  return ctx.userId ?? errorJson("user_required", 403);
}

async function state(ctx: AdminContext): Promise<Json> {
  return await rpcJson(ctx, "fn_advertiser_state", { p_shop_id: ctx.shopId });
}

function scopesOf(st: Json): { granted: string[]; missing: string[] } {
  const g = String(st.grantedScopes ?? "");
  return { granted: g.split(",").map((s) => s.trim()).filter(Boolean), missing: missingScopes(g, DISCOUNT_SCOPE) };
}

function publicState(st: Json): Json {
  const { grantedScopes: _g, shopCategories, ...rest } = st;
  return { ...rest, shopCategories: shopCategories ?? [], scopes: scopesOf(st) };
}

/** Online Store primary domain (no scope needed). Best effort: null when Shopify cannot be reached. */
export async function readPrimaryDomain(ctx: AdminContext): Promise<string | null> {
  try {
    const d = await ctx.graphql<{ shop?: { primaryDomain?: { host?: string } } }>(
      "query ShopPrimaryDomain { shop { primaryDomain { host } } }",
    );
    const h = String(d?.shop?.primaryDomain?.host ?? "").toLowerCase();
    return DOMAIN_RE.test(h) ? h : null;
  } catch (e) {
    logError("primary domain read failed", e, { shopId: ctx.shopId });
    return null;
  }
}

/**
 * U2 integration (SCOPE_U2 3.3, 5.1): probe the brand's discount link route right away (made-up code, 5 s, never a
 * real code) instead of waiting for the daily job. Best effort: a failure leaves checked_at null, so the job retries.
 */
async function probeBrandNow(ctx: AdminContext, brandId: number): Promise<void> {
  try {
    await runDiscountLinkProbe({ rpc: ctx.deps.db.rpc, fetch: ctx.deps.fetch }, { brandId });
  } catch (e) {
    logError("discount link probe failed", e, { shopId: ctx.shopId });
  }
}

const offerId = (s: string) => (/^\d{1,15}$/.test(s) ? Number(s) : null);

async function offerAction(ctx: AdminContext, id: string, action: "pause" | "resume" | "end"): Promise<Response> {
  const dealId = offerId(id);
  if (dealId === null) return errorJson("offer_not_found", 404);
  const r = await rpcJson(ctx, "fn_advertiser_offer_action", { p_shop_id: ctx.shopId, p_deal_id: dealId, p_action: action });
  return r.error ? fail(r) : json(r);
}

// ------------------------------------------------------------------------------------------- routes
export const advertiserRoutes: Record<string, Route> = {
  "GET /legal/current": async (ctx) => {
    return json(await rpcJson(ctx, "fn_legal_current", { p_shop_id: ctx.shopId }));
  },

  "POST /host/terms": async (ctx) => {
    const user = userOr403(ctx);
    if (user instanceof Response) return user;
    const body = await readBody(ctx);
    if (!body || !isStr(body.version) || !VERSION_RE.test(body.version)) return errorJson("unknown_version", 400);
    const r = await rpcJson(ctx, "fn_legal_accept", { p_shop_id: ctx.shopId, p_doc: "host_terms", p_version: body.version, p_user: user });
    return r.error ? fail(r) : json(r);
  },

  "GET /advertiser/state": async (ctx) => {
    return json(publicState(await state(ctx)));
  },

  "POST /advertiser/enable": async (ctx) => {
    const body = await readBody(ctx);
    if (!body) return errorJson("invalid_body", 400);
    const v = validateEnable(body);
    if ("error" in v) return errorJson(v.error, 400);
    const user = userOr403(ctx);
    if (user instanceof Response) return user;
    const domain = await readPrimaryDomain(ctx);
    const r = await rpcJson(ctx, "fn_advertiser_enable", {
      p_shop_id: ctx.shopId, p_user: user, p_terms_version: v.terms, p_learning_version: v.learning, p_primary_domain: domain,
    });
    if (r.error) return fail(r);
    const missing = scopesOf(await state(ctx)).missing;
    // SCOPE 6.1: the SPA asks for the optional write_discounts scope with shopify.scopes.request when told to.
    return json(missing.length ? { ok: true, needsScopes: missing } : { ok: true });
  },

  "POST /advertiser/scopes/refresh": async (ctx) => {
    try {
      await ctx.accessToken(true); // token exchange returns the scopes granted now; TokenService stores them
    } catch (e) {
      logError("scope refresh token exchange failed", e, { shopId: ctx.shopId });
    }
    return json(scopesOf(await state(ctx)));
  },

  "GET /advertiser/consent": async (ctx) => {
    const st = await state(ctx);
    return json({ terms: st.terms, learning: st.learning });
  },

  "PUT /advertiser/consent": async (ctx) => {
    const body = await readBody(ctx);
    if (!body || typeof body.learning !== "boolean") return errorJson("invalid_body", 400);
    if (body.learning && (!isStr(body.version) || !VERSION_RE.test(body.version))) return errorJson("unknown_version", 400);
    const user = userOr403(ctx);
    if (user instanceof Response) return user;
    const r = await rpcJson(ctx, "fn_advertiser_consent_set", {
      p_shop_id: ctx.shopId, p_user: user, p_learning: body.learning, p_version: body.learning ? body.version : null,
    });
    return r.error ? fail(r) : json(r);
  },

  "GET /advertiser/brand": async (ctx) => {
    const st = await state(ctx);
    return st.brand ? json(st.brand) : errorJson("brand_not_found", 404);
  },

  "PUT /advertiser/brand": async (ctx) => {
    const body = await readBody(ctx);
    if (!body) return errorJson("invalid_body", 400);
    const st = await state(ctx);
    if (!st.enabled) return errorJson("advertiser_not_enabled", 403);
    // Completeness of a new brand is checked in SQL, which also knows about a v1 brand row it can take over.
    const v = validateBrand(body, false);
    if ("error" in v) return errorJson(v.error, 400);
    const r = await rpcJson(ctx, "fn_advertiser_brand_put", { p_shop_id: ctx.shopId, p_patch: v.patch });
    if (r.error) return fail(r);
    const link = r.discountLink as Json | undefined;
    if (link?.host && !link.checkedAt && r.brandId) {
      await probeBrandNow(ctx, Number(r.brandId));
      return json(await rpcJson(ctx, "fn_advertiser_brand_json", { p_brand_id: Number(r.brandId) }));
    }
    return json(r);
  },

  "POST /advertiser/brand/link-check": async (ctx) => {
    const st = await state(ctx);
    const b = st.brand as Json | null;
    if (!b) return errorJson("brand_not_found", 404);
    await probeBrandNow(ctx, Number(b.brandId));
    const fresh = await rpcJson(ctx, "fn_advertiser_brand_json", { p_brand_id: Number(b.brandId) });
    return json(fresh.discountLink ?? { mode: "copy", host: null, checkedAt: null });
  },

  "GET /advertiser/guidance": async (ctx) => {
    const c = ctx.url.searchParams.get("category");
    let cats: string[];
    if (c) {
      if (!CODE_RE.test(c)) return errorJson("invalid_category", 400);
      cats = [c];
    } else {
      const st = await state(ctx);
      const b = st.brand as Json | null;
      cats = ((b?.categories as string[] | undefined)?.length ? b!.categories : st.shopCategories ?? []) as string[];
    }
    const rows = await ctx.deps.db.rpc("fn_discount_guidance", { p_categories: cats });
    return json({ label: GUIDANCE_LABEL, rows: rows ?? [], genericText: GUIDANCE_GENERIC });
  },

  "GET /advertiser/offers": async (ctx) => {
    return json(await ctx.deps.db.rpc("fn_advertiser_offers", { p_shop_id: ctx.shopId }) ?? []);
  },

  "POST /advertiser/offers": async (ctx) => {
    const body = await readBody(ctx);
    if (!body) return errorJson("invalid_body", 400);
    const v = validateOffer(body, true);
    if ("error" in v) return errorJson(v.error, 400);
    const r = await rpcJson(ctx, "fn_advertiser_offer_create", { p_shop_id: ctx.shopId, p_offer: v.offer });
    return r.error ? fail(r) : json(r, 201);
  },

  "PATCH /advertiser/offers/:id": async (ctx, params) => {
    const dealId = offerId(params.id);
    if (dealId === null) return errorJson("offer_not_found", 404);
    const body = await readBody(ctx);
    if (!body) return errorJson("invalid_body", 400);
    const v = validateOffer(body, false);
    if ("error" in v) return errorJson(v.error, 400);
    const r = await rpcJson(ctx, "fn_advertiser_offer_update", { p_shop_id: ctx.shopId, p_deal_id: dealId, p_patch: v.offer });
    return r.error ? fail(r) : json(r);
  },

  "POST /advertiser/offers/:id/pause": (ctx, p) => offerAction(ctx, p.id, "pause"),
  "POST /advertiser/offers/:id/resume": (ctx, p) => offerAction(ctx, p.id, "resume"),
  "POST /advertiser/offers/:id/end": (ctx, p) => offerAction(ctx, p.id, "end"),
};
