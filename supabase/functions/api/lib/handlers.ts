// Shoperks public API logic (ingest, px, offers, track, claim). Framework-free:
// every handler takes an `rpc` port and returns { status, body | redirect }.
// index.ts wires `rpc` to supabase-js; tests wire it to a local Postgres.
import { hash32, isDealClaimable, type OfferContext, type OfferOut, publicClaimed, selectOffers, type SelectionResult, U1_SCORE } from "./selection.ts";
import { jitFromLookup, type JitVerify, type OrderLookup, uniqueCodeGate } from "./verify.ts";
import { shopLink, withSp } from "../../_shared/links.ts";
import { verifyUnsubToken } from "../../_shared/unsub.ts";

export type Rpc = (fn: string, args: Record<string, unknown>) => Promise<unknown>;

export interface Result {
  status: number;
  body?: unknown;
  location?: string;
  text?: string; // plain-text answer (U2 /unsubscribe)
}

/** Request facts the Deno wrapper knows (index.ts). ipHash: salted hash of the client IP, never the IP. */
export interface RequestMeta {
  ipHash?: string | null;
  /** WP10: just-in-time host order lookup for unique-code claims (index.ts wires it; absent in U1 tests). */
  orderLookup?: OrderLookup;
}

/**
 * Volume limits (review M5). Cheap fixed windows in Postgres (fn_rate_check). They do not prove an
 * order is real (Update 2's verified order webhooks do), they cap how fast one client or one order can
 * fabricate orders or claims. [limit, window seconds]
 */
export const RATE_LIMITS = {
  ingestPerPid: [20, 600],
  ingestPerIp: [120, 3600],
  claimPerPid: [10, 600],
  claimPerIp: [20, 3600],
  // Attempts to see the code of an order that already has a claim (reveal, or /claim on that order):
  // each attempt tests one email, so they get a tight budget (review R3).
  revealPerPid: [5, 86400],
  revealPerIp: [10, 3600],
  // /px impressions (review R4). Over the limit the icon still loads; nothing is recorded.
  pxPerIp: [120, 3600],
  // U2 (WP10/WP18): just-in-time Admin API order lookup, at most once per order per minute (SCOPE_U2 3.5).
  // Applied in verify.ts (JIT_LIMIT, same value) under the key jit:<pid>.
  jitPerPid: [1, 60],
  // U2 (WP19): one-click unsubscribe (SCOPE_U2 10.1).
  unsubPerIp: [30, 3600],
} as const;

/** Claims a host may get per UTC day on top of its impressions that day (fn_host_claim_cap, review R1). */
export const HOST_CLAIM_SLACK = 25;

/** Counts one hit per key; false when any key is over its limit. A broken limiter never blocks buyers. */
export async function withinLimits(
  rpc: Rpc, checks: [key: string | null | undefined, limit: readonly [number, number]][],
): Promise<boolean> {
  const use = checks.filter(([k]) => typeof k === "string" && k.length > 0) as [string, readonly [number, number]][];
  if (!use.length) return true;
  try {
    const ok = await rpc("fn_rate_check", {
      p_keys: use.map(([k]) => k),
      p_limits: use.map(([, l]) => l[0]),
      p_windows: use.map(([, l]) => l[1]),
    });
    return ok !== false;
  } catch (_e) {
    return true;
  }
}

const RATE_LIMITED: Result = { status: 429, body: { error: "rate_limited" } };
const NO_MATCH: Result = { status: 404, body: { error: "no_matching_claim" } };

/** True while the host's claims today are below its impressions today plus HOST_CLAIM_SLACK. Fails open. */
export async function hostClaimCapOk(rpc: Rpc, hostShopId: number): Promise<boolean> {
  try {
    return (await rpc("fn_host_claim_cap_ok", { p_host_shop_id: hostShopId, p_slack: HOST_CLAIM_SLACK })) !== false;
  } catch (_e) {
    return true;
  }
}

export const MAX_BODY = 8_192;
export const MAX_PID = 128;
const MAX_STR = 256;
export const DOMAIN_RE = /^[a-z0-9][a-z0-9.-]{2,254}\.[a-z]{2,}$/;
export const VALID_EVENTS = ["impression", "click", "portal_view", "deal_selected", "coupon_allocated", "redemption", "shop_click"];
/** shop_click metadata.mode (SCOPE_U2 10.1): auto-apply link, plain link + copy code, or lift-test link arm. */
export const SHOP_CLICK_MODES = ["auto", "copy", "link"];
// Neutral gift icon (SCOPE 4.1: no Shoperks branding in checkout). Served by shoperks.in.
export const ICON_URL = "https://www.shoperks.in/gift-icon.png";

export function asId(v: unknown): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n < 1e15 ? n : null;
}

export function clip(v: unknown, max = MAX_STR): string {
  return String(v ?? "").slice(0, max);
}

export function publicId(storeType: string, orderId: string, storeId: string): string {
  return btoa(`${storeType}:${orderId}:${storeId}`).replaceAll("=", "").replaceAll("+", "-").replaceAll("/", "_");
}

const IPV4_RE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IPV6_RE = /^[0-9a-f:.]{2,45}$/i;

/**
 * Salted hash of the client IP for rate-limit keys (no raw IP is stored). Review R1.
 *
 * Only `CF-Connecting-IP` is used. Supabase's API gateway (*.supabase.co, edge functions included) sits
 * behind Cloudflare, which sets CF-Connecting-IP to the address that connected to it, as a single IP.
 * X-Forwarded-For is NOT used: Cloudflare keeps a client-sent X-Forwarded-For and appends to it, so its
 * first entry is whatever the client wrote (a fresh rate-limit bucket per request), and its last entry
 * can be an internal proxy shared by many users. Sources:
 *   https://developers.cloudflare.com/fundamentals/reference/http-headers/ (CF-Connecting-IP, X-Forwarded-For)
 *   https://github.com/orgs/supabase/discussions/34647 (spoofed X-Forwarded-For reaches the function first,
 *   cf-connecting-ip holds the real address)
 * Safe fallback: no usable CF-Connecting-IP (header missing, not an IP) means no per-IP key at all, never a
 * client-controlled one. The per-pid limits and the per-host daily claim cap still apply.
 * To confirm on the live project (docs/v2/ROLLOUT_U1.md step 7): a request with a forged X-Forwarded-For
 * and CF-Connecting-IP must still land in the caller's own bucket.
 */
export function clientIp(headers: Headers): string | null {
  const raw = (headers.get("cf-connecting-ip") ?? "").trim();
  if (!raw || raw.includes(",")) return null;
  return IPV4_RE.test(raw) || (raw.includes(":") && IPV6_RE.test(raw)) ? raw.toLowerCase() : null;
}

export async function ipHashFrom(headers: Headers, salt: string): Promise<string | null> {
  const ip = clientIp(headers);
  if (!ip) return null;
  return (await sha256Hex(`${salt}:${ip}`)).slice(0, 32);
}

export async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface IngestInput {
  storeType: string;
  shopDomain: string;
  orderIdentifier: string;
  amount: number | null;
  currency: string | null;
  couponCode: string | null;
}

/** U1: amount and currency are optional (px no longer sends them). Order id "0" (editor preview) is rejected. */
export function validateIngest(raw: Record<string, unknown>): IngestInput | { error: string } {
  const storeType = clip(raw.storeType || "shopify", 20);
  const shopDomain = clip(raw.shopDomain, 254).toLowerCase().trim();
  const orderIdentifier = clip(raw.orderIdentifier, 64).trim();
  const hasAmount = raw.amount !== undefined && raw.amount !== null && raw.amount !== "";
  const amount = hasAmount ? Math.round(Number(raw.amount)) : null;
  const currency = raw.currency ? clip(raw.currency, 3).toUpperCase() : null;
  const couponCode = raw.couponCode ? clip(raw.couponCode, 64).trim() : null;

  if (!["shopify", "woo_commerce", "wordpress"].includes(storeType)) return { error: "invalid storeType" };
  if (!DOMAIN_RE.test(shopDomain)) return { error: "invalid shopDomain" };
  if (!orderIdentifier || !/^[\w-]+$/.test(orderIdentifier)) return { error: "invalid orderIdentifier" };
  if (orderIdentifier === "0") return { error: "invalid orderIdentifier" };
  if (amount !== null && !(amount > 0 && amount < 1e12)) return { error: "invalid amount" };
  if (currency !== null && !/^[A-Z]{3}$/.test(currency)) return { error: "invalid currency" };
  return { storeType, shopDomain, orderIdentifier, amount, currency, couponCode };
}

export async function ingest(rpc: Rpc, inp: IngestInput): Promise<string> {
  const pid = publicId(inp.storeType, inp.orderIdentifier, inp.shopDomain);
  await rpc("fn_api_ingest", {
    p_pid: pid,
    p_store_type: inp.storeType,
    p_shop: inp.shopDomain,
    p_order: inp.orderIdentifier,
    p_amount: inp.amount,
    p_currency: inp.currency,
    p_coupon: inp.couponCode,
  });
  return pid;
}

export async function handleIngest(rpc: Rpc, body: Record<string, unknown> | null, meta: RequestMeta = {}): Promise<Result> {
  if (!body) return { status: 400, body: { error: "invalid body" } };
  const v = validateIngest(body);
  if ("error" in v) return { status: 400, body: { error: v.error } };
  const pid = publicId(v.storeType, v.orderIdentifier, v.shopDomain);
  const ok = await withinLimits(rpc, [
    [`ingest:pid:${pid}`, RATE_LIMITS.ingestPerPid],
    [meta.ipHash ? `ingest:ip:${meta.ipHash}` : null, RATE_LIMITS.ingestPerIp],
  ]);
  if (!ok) return RATE_LIMITED;
  return { status: 201, body: { pid: await ingest(rpc, v) } };
}

/**
 * GET /px?shop&order[&preview=1]. Always 302 to the gift icon.
 * preview=1, or a missing / "0" order id: sets block_seen_at only (checkout editor ping).
 * Real order: ingest (no amount) + one impression per order with host_shop_id.
 */
export async function handlePx(rpc: Rpc, params: URLSearchParams, meta: RequestMeta = {}): Promise<Result> {
  const redirect: Result = { status: 302, location: ICON_URL };
  try {
    const shop = clip(params.get("shop"), 254).toLowerCase().trim();
    if (!DOMAIN_RE.test(shop)) return redirect;
    const order = clip(params.get("order"), 64).trim();
    const preview = params.get("preview") === "1" || !order || order === "0";
    if (preview) {
      await rpc("fn_api_px", { p_shop: shop, p_order: null, p_pid: null });
      return redirect;
    }
    const v = validateIngest({ storeType: "shopify", shopDomain: shop, orderIdentifier: order });
    if ("error" in v) return redirect;
    // Review R4: cap impressions per client. Over the limit the icon still loads, nothing is recorded.
    if (!(await withinLimits(rpc, [[meta.ipHash ? `px:ip:${meta.ipHash}` : null, RATE_LIMITS.pxPerIp]]))) return redirect;
    await rpc("fn_api_px", { p_shop: shop, p_order: order, p_pid: publicId("shopify", order, shop) });
  } catch (_e) { /* the beacon must never break the image */ }
  return redirect;
}

export async function loadContext(rpc: Rpc, pid: string): Promise<OfferContext> {
  return (await rpc("fn_offer_context", { p_pid: pid })) as OfferContext;
}

/**
 * SCOPE_U2 11 "Price-band hides": a count per request, logged for 1 in 10 orders (by pid hash), never the
 * pid or the deals. Read from the function logs; nothing is stored.
 */
export function logPriceBandHides(sel: Pick<SelectionResult, "excluded">, pid: string, log: (s: string) => void = console.log): void {
  const n = Object.values(sel.excluded).filter((r) => r === "price_band").length;
  if (n > 0 && hash32(`pb:${pid}`) % 10 === 0) log(JSON.stringify({ event: "price_band_hides", n }));
}

interface ServeRow { deal_id: number | string; ref_token: string | null; arm: string | null }

/**
 * Lift test (SCOPE_U2 7.3): a "link" serve shows the brand with "Visit {brand}" and no claim form; its link is the
 * brand website with the serve's sp token, so an order from it is attributed exactly like a coupon-arm order.
 * "coupon" serves keep mode "coupon" and get no shopUrl here (their link with sp comes back with the claim).
 */
export function applyServeArms(offers: OfferOut[], rows: unknown): void {
  const byDeal = new Map<string, ServeRow>();
  for (const r of (Array.isArray(rows) ? rows : []) as ServeRow[]) byDeal.set(String(r.deal_id), r);
  for (const o of offers) {
    const r = byDeal.get(String(o.dealId));
    const arm = r?.arm === "link" || r?.arm === "coupon" ? r.arm : o.mode;
    if (arm === "link") {
      o.mode = "link";
      o.shopUrl = withSp(o.brand.website, r?.ref_token ?? null) ?? o.brand.website;
    } else {
      o.mode = "coupon";
      delete o.shopUrl;
    }
  }
}

export async function handleOffers(rpc: Rpc, params: URLSearchParams): Promise<Result> {
  const pid = clip(params.get("pid"), MAX_PID).trim();
  if (!pid) return { status: 400, body: { error: "pid_required" } };
  const limit = Number(params.get("limit")) || undefined;
  const ctx = await loadContext(rpc, pid);
  const sel = selectOffers(ctx, U1_SCORE, limit);
  logPriceBandHides(sel, pid);
  if (sel.offers.length && sel.hostShopId) {
    // Re-review R2: stored link serves that must become claimable coupons (nothing else of the order is left).
    if (sel.releaseLinks?.length) await rpc("fn_serve_release_link", { p_pid: pid, p_deal_ids: sel.releaseLinks });
    // U2 (WP10 schema, 016; WP21 arms): each serve gets its ref_token (the sp landing token used for attribution)
    // and its lift arm. New serves take the arm selectOffers assigned (stored arm first, else the deterministic
    // hash); a stored arm never changes in SQL, and the arm SQL returns is the one the buyer sees.
    const rows = await rpc("fn_record_serves_v2", {
      p_pid: pid,
      p_host_shop_id: sel.hostShopId,
      p_deal_ids: sel.offers.map((o) => o.dealId),
      p_arms: sel.offers.map((o) => o.mode),
      // Review U2 M2: serves kept out of the lift test so the order still has an offer to claim.
      p_excluded: sel.offers.map((o) => (sel.liftExcluded ?? []).includes(o.dealId)),
    });
    applyServeArms(sel.offers, rows);
  }
  const body: Record<string, unknown> = { offers: sel.offers, pid };
  if (sel.reason) body.reason = sel.reason;
  // Never a code here (review M5): anyone who guesses a pid can call /offers.
  const claimed = publicClaimed(sel.claimed);
  if (claimed) body.claimed = claimed;
  return { status: 200, body };
}

export async function handleTrack(rpc: Rpc, body: Record<string, unknown> | null): Promise<Result> {
  if (!body) return { status: 400, body: { error: "invalid body" } };
  const event = clip(body.event, 32);
  if (!VALID_EVENTS.includes(event)) return { status: 400, body: { error: "invalid event" } };
  // Server-side facts only: impressions come from /px and coupon_allocated / redemption from the DB.
  if (["impression", "coupon_allocated", "redemption"].includes(event)) return { status: 400, body: { error: "invalid event" } };
  const pid = body.pid ? clip(body.pid, MAX_PID) : null;
  let metadata: Record<string, unknown> = {};
  if (typeof body.metadata === "object" && body.metadata !== null) {
    const s = JSON.stringify(body.metadata);
    if (s.length <= 2048) metadata = JSON.parse(s);
  }
  if (event === "shop_click") {
    // Only the link kind is kept: no URL, no code.
    const mode = (metadata as { mode?: unknown }).mode;
    if (typeof mode !== "string" || !SHOP_CLICK_MODES.includes(mode)) return { status: 400, body: { error: "invalid metadata" } };
    if (!pid || !asId(body.dealId)) return { status: 400, body: { error: "invalid event" } };
    metadata = { mode };
  }
  await rpc("fn_api_track", {
    p_event: event,
    p_pid: pid,
    p_brand_id: asId(body.brandId),
    p_deal_id: asId(body.dealId),
    p_metadata: metadata,
  });
  return { status: 201, body: { ok: true } };
}

interface ClaimRow {
  status: string;
  code: string | null;
  deal_title: string | null;
  brand_name: string | null;
  brand_website: string | null;
  valid_till: string | Date | null;
  // v2 (fn_claim_offer_v2, fn_claim_reveal_v2, migration 017)
  expires_at?: string | Date | null;
  link_mode?: string | null;
  link_host?: string | null;
  ref_token?: string | null;
}

const iso = (v: string | Date | null | undefined) => (v == null ? null : new Date(v).toISOString());

/** Migration 025: the coupon exists but is worth nothing any more. */
const isSpent = (status: string) => status === "already_used" || status === "already_expired";

/**
 * What the buyer sees for a claim. code is null when the claim belongs to another contact (not theirs to see);
 * then there is no expiry, no token and only the plain brand link. An auto-apply link contains the code, so it
 * exists only next to the code (links.ts shopLink).
 */
export function claimView(r: ClaimRow) {
  const code = r.code ?? null;
  const link = shopLink({
    mode: r.link_mode, host: r.link_host, code, website: r.brand_website, token: code ? r.ref_token ?? null : null,
  });
  return {
    code,
    title: r.deal_title,
    brand: { name: r.brand_name, website: r.brand_website },
    validTill: iso(r.valid_till),
    expiresAt: code ? iso(r.expires_at ?? r.valid_till) : null,
    linkMode: link?.mode ?? "copy",
    shopUrl: link?.url ?? null,
  };
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
/** Same pattern as t_legal_doc.version (014). The DB decides whether the version exists. */
export const CONSENT_VERSION_RE = /^\d{4}-\d{2}-\d{2}(\.\d+)?$/;
/** Seconds the portal waits before asking again while the host order is being confirmed (SCOPE_U2 3.5). */
export const ORDER_RETRY_AFTER = 4;

export interface ClaimDeps {
  /**
   * Just-in-time Admin API lookup of the host order (GraphQL order(id:) on the host store, 2 s budget), which
   * upserts t_host_order like the orders/create webhook would. Resolves true when the order was found.
   * Run by uniqueCodeGate (verify.ts) at most once per order per minute (rate key jit:<pid>). When absent,
   * RequestMeta.orderLookup (index.ts) is used through jitFromLookup; with neither, the portal retries until
   * the webhook lands.
   */
  jitVerify?: JitVerify;
}

/**
 * POST /claim {pid, dealId, email, name, consent:true, consentVersion, reminder?, reminderVersion?}: one claim per
 * order (Update 2: versioned consent stored with its hash, optional reminder consent, verified orders for unique
 * codes, expiry and shop link in the answer).
 * POST /claim {pid, email, reveal:true}: show this order's existing claim again, only when the email is the one
 * that claimed it (no consent needed: nothing new is stored). Both are volume limited per pid and per IP hash.
 */
export async function handleClaim(
  rpc: Rpc, body: Record<string, unknown> | null, meta: RequestMeta = {}, deps: ClaimDeps = {},
): Promise<Result> {
  if (!body) return { status: 400, body: { error: "invalid body" } };
  const dealId = asId(body.dealId);
  const email = clip(body.email, 254).trim().toLowerCase();
  const name = clip(body.name, 100).trim();
  const pid = body.pid ? clip(body.pid, MAX_PID).trim() : "";
  const reveal = body.reveal === true;
  if (!reveal && !dealId) return { status: 400, body: { error: "dealId is required" } };
  if (!pid) return { status: 400, body: { error: "pid_required" } };
  if (!EMAIL_RE.test(email)) return { status: 400, body: { error: "valid email is required" } };
  if (!reveal && body.consent !== true) return { status: 400, body: { error: "consent is required" } };
  const consentVersion = clip(body.consentVersion, 20);
  const reminder = body.reminder === true;
  const reminderVersion = reminder ? clip(body.reminderVersion, 20) : null;
  if (!reveal) {
    if (body.reminder !== undefined && typeof body.reminder !== "boolean") return { status: 400, body: { error: "invalid reminder" } };
    if (!CONSENT_VERSION_RE.test(consentVersion)) return { status: 400, body: { error: "consent_version_unknown" } };
    if (reminder && !CONSENT_VERSION_RE.test(reminderVersion ?? "")) return { status: 400, body: { error: "consent_version_unknown" } };
  }

  const ok = await withinLimits(rpc, [
    [`claim:pid:${pid}`, RATE_LIMITS.claimPerPid],
    [meta.ipHash ? `claim:ip:${meta.ipHash}` : null, RATE_LIMITS.claimPerIp],
  ]);
  if (!ok) return RATE_LIMITED;

  // Review R3: every attempt to see the code of an already-claimed order tests one email, so it spends
  // the small reveal budget, and a miss always gets the same answer (no claim, wrong email, unknown pid).
  const revealBudget = () => withinLimits(rpc, [
    [`reveal:pid:${pid}`, RATE_LIMITS.revealPerPid],
    [meta.ipHash ? `reveal:ip:${meta.ipHash}` : null, RATE_LIMITS.revealPerIp],
  ]);
  if (reveal) {
    if (!(await revealBudget())) return RATE_LIMITED;
    const data = await rpc("fn_claim_reveal_v2", { p_pid: pid, p_contact_hash: await sha256Hex(email) });
    const row = (Array.isArray(data) ? data[0] : data) as ClaimRow | undefined;
    if (row && isSpent(row.status)) return { status: 409, body: { error: row.status, claimed: claimView({ ...row, code: null }) } };
    if (!row || row.status !== "ok" || !row.code) return { ...NO_MATCH };
    return { status: 200, body: claimView(row) };
  }
  if (!dealId) return { status: 400, body: { error: "dealId is required" } };

  const ctx = await loadContext(rpc, pid);
  if (!ctx.order || !ctx.host || ctx.host.uninstalledAt) return { status: 404, body: { error: "deal_not_available" } };
  // An order that already claimed skips the re-check so retries return the same code
  // (fn_claim_offer answers ok for the same deal, already_claimed for another deal).
  if (ctx.claimed) {
    if (!(await revealBudget())) return RATE_LIMITED;
  } else {
    // Lift test link arm (SCOPE_U2 7.3): shown without a coupon, never claimable (also enforced in SQL).
    const arms = (ctx as unknown as { serveArms?: Record<string, string> }).serveArms;
    const chk = isDealClaimable(ctx, dealId);
    if (!chk.ok) return { status: 409, body: { error: "not_available" } };
    // Re-review R2: a stored link serve is claimable only when nothing else of the order is left (isDealClaimable);
    // then it is released in SQL first, so the SQL link refusal does not apply to it.
    if (arms && arms[String(dealId)] === "link") await rpc("fn_serve_release_link", { p_pid: pid, p_deal_ids: [dealId] });
    // Review R1: per-host daily cap tied to that host's impressions. Real claims follow a banner view;
    // a script inventing orders (with or without spoofed IPs) runs out here.
    if (!(await hostClaimCapOk(rpc, ctx.host.id))) return RATE_LIMITED;
    // WP10 (review M5): unique codes only for orders the host's store confirmed (webhook or JIT lookup).
    const jit = deps.jitVerify ?? (meta.orderLookup ? jitFromLookup(rpc, meta.orderLookup) : undefined);
    const gate = await uniqueCodeGate(rpc, ctx, dealId, pid, jit, (key, limit) => withinLimits(rpc, [[key, limit]]));
    if (gate) return gate;
  }

  const contactHash = await sha256Hex(email);
  const host = ctx.host;
  const claimOnce = async () => {
    const data = await rpc("fn_claim_offer_v2", {
      p_deal_id: dealId,
      p_pid: pid,
      p_host_shop_id: host.id,
      p_contact_hash: contactHash,
      p_email: email,
      p_name: name,
      p_consent_version: consentVersion,
      p_reminder: reminder,
      p_reminder_version: reminderVersion,
      p_require_verified: true,
    });
    return (Array.isArray(data) ? data[0] : data) as ClaimRow | undefined;
  };
  // fn_claim_offer_v2 enforces the verified-order rule again in SQL (p_require_verified); the JIT lookup has
  // already run in uniqueCodeGate, so an order_unverified here is answered with a retry, not a second lookup.
  const row = await claimOnce();
  if (!row || row.status === "not_found") return { status: 404, body: { error: "deal_not_available" } };
  if (row.status === "pid_required") return { status: 400, body: { error: "pid_required" } };
  if (row.status === "consent_version_unknown") return { status: 400, body: { error: "consent_version_unknown" } };
  if (row.status === "order_unverified") return { status: 409, body: { error: "order_unverified", retryAfter: ORDER_RETRY_AFTER } };
  // Review U2 M3: the host order was cancelled, voided, fully refunded or is too old: final, no retry.
  if (row.status === "order_cancelled") return { status: 409, body: { error: "not_available" } };
  if (row.status === "already_claimed") return { status: 409, body: { error: "already_claimed", claimed: claimView(row) } };
  // Same contact already holds this deal from an earlier order: their code again, this order stays unclaimed.
  if (row.status === "already_have") return { status: 409, body: { error: "already_have", claimed: claimView(row) } };
  // This email already used this coupon (or let it run out): say so, never hand the dead code out again.
  if (isSpent(row.status)) return { status: 409, body: { error: row.status, claimed: claimView({ ...row, code: null }) } };
  if (row.status !== "ok") return { status: 409, body: { error: row.status } };
  return { status: 200, body: claimView(row) };
}

/** Same words for every outcome (no oracle). */
export const UNSUB_TEXT = "Done. Shoperks will not email this address again. You can still use any coupon you already have.";

/**
 * POST /unsubscribe?t=<token> (RFC 8058 one-click, and the unsubscribe.html button). Always 200 plain text: a valid
 * token adds the contact hash to the suppression list; a tampered, unknown or rate-limited request changes nothing.
 */
export async function handleUnsubscribe(
  rpc: Rpc, token: string | null, meta: RequestMeta = {}, secret?: string,
): Promise<Result> {
  const done: Result = { status: 200, text: UNSUB_TEXT };
  try {
    if (!(await withinLimits(rpc, [[meta.ipHash ? `unsub:ip:${meta.ipHash}` : null, RATE_LIMITS.unsubPerIp]]))) return done;
    const hash = await verifyUnsubToken(secret, token);
    if (hash) await rpc("fn_email_unsubscribe", { p_contact_hash: hash, p_reason: "unsubscribe" });
  } catch (_e) { /* same answer */ }
  return done;
}
