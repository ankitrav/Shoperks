// Shoperks public API logic (ingest, px, offers, track, claim). Framework-free:
// every handler takes an `rpc` port and returns { status, body | redirect }.
// index.ts wires `rpc` to supabase-js; tests wire it to a local Postgres.
import { isDealClaimable, type OfferContext, selectOffers, U1_SCORE } from "./selection.ts";

export type Rpc = (fn: string, args: Record<string, unknown>) => Promise<unknown>;

export interface Result {
  status: number;
  body?: unknown;
  location?: string;
}

export const MAX_BODY = 8_192;
export const MAX_PID = 128;
const MAX_STR = 256;
export const DOMAIN_RE = /^[a-z0-9][a-z0-9.-]{2,254}\.[a-z]{2,}$/;
export const VALID_EVENTS = ["impression", "click", "portal_view", "deal_selected", "coupon_allocated", "redemption"];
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

export async function handleIngest(rpc: Rpc, body: Record<string, unknown> | null): Promise<Result> {
  if (!body) return { status: 400, body: { error: "invalid body" } };
  const v = validateIngest(body);
  if ("error" in v) return { status: 400, body: { error: v.error } };
  return { status: 201, body: { pid: await ingest(rpc, v) } };
}

/**
 * GET /px?shop&order[&preview=1]. Always 302 to the gift icon.
 * preview=1, or a missing / "0" order id: sets block_seen_at only (checkout editor ping).
 * Real order: ingest (no amount) + one impression per order with host_shop_id.
 */
export async function handlePx(rpc: Rpc, params: URLSearchParams): Promise<Result> {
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
    await rpc("fn_api_px", { p_shop: shop, p_order: order, p_pid: publicId("shopify", order, shop) });
  } catch (_e) { /* the beacon must never break the image */ }
  return redirect;
}

export async function loadContext(rpc: Rpc, pid: string): Promise<OfferContext> {
  return (await rpc("fn_offer_context", { p_pid: pid })) as OfferContext;
}

export async function handleOffers(rpc: Rpc, params: URLSearchParams): Promise<Result> {
  const pid = clip(params.get("pid"), MAX_PID).trim();
  if (!pid) return { status: 400, body: { error: "pid_required" } };
  const limit = Number(params.get("limit")) || undefined;
  const ctx = await loadContext(rpc, pid);
  const sel = selectOffers(ctx, U1_SCORE, limit);
  if (sel.offers.length && sel.hostShopId) {
    await rpc("fn_record_serves", {
      p_pid: pid,
      p_host_shop_id: sel.hostShopId,
      p_deal_ids: sel.offers.map((o) => o.dealId),
    });
  }
  const body: Record<string, unknown> = { offers: sel.offers, pid };
  if (sel.reason) body.reason = sel.reason;
  if (sel.claimed) body.claimed = sel.claimed;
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
  valid_till: string | null;
}

function claimView(r: ClaimRow) {
  return { code: r.code, title: r.deal_title, brand: { name: r.brand_name, website: r.brand_website }, validTill: r.valid_till };
}

export async function handleClaim(rpc: Rpc, body: Record<string, unknown> | null): Promise<Result> {
  if (!body) return { status: 400, body: { error: "invalid body" } };
  const dealId = asId(body.dealId);
  const email = clip(body.email, 254).trim().toLowerCase();
  const name = clip(body.name, 100).trim();
  const pid = body.pid ? clip(body.pid, MAX_PID).trim() : "";
  if (!dealId) return { status: 400, body: { error: "dealId is required" } };
  if (!pid) return { status: 400, body: { error: "pid_required" } };
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { status: 400, body: { error: "valid email is required" } };
  if (body.consent !== true) return { status: 400, body: { error: "consent is required" } };

  const ctx = await loadContext(rpc, pid);
  if (!ctx.order || !ctx.host || ctx.host.uninstalledAt) return { status: 404, body: { error: "deal_not_available" } };
  // An order that already claimed skips the re-check so retries return the same code
  // (fn_claim_offer answers ok for the same deal, already_claimed for another deal).
  if (!ctx.claimed) {
    const chk = isDealClaimable(ctx, dealId);
    if (!chk.ok) return { status: 409, body: { error: "not_available" } };
  }

  const contactHash = await sha256Hex(email);
  const data = await rpc("fn_claim_offer", {
    p_deal_id: dealId,
    p_pid: pid,
    p_host_shop_id: ctx.host.id,
    p_contact_hash: contactHash,
    p_email: email,
    p_name: name,
  });
  const row = (Array.isArray(data) ? data[0] : data) as ClaimRow | undefined;
  if (!row || row.status === "not_found") return { status: 404, body: { error: "deal_not_available" } };
  if (row.status === "pid_required") return { status: 400, body: { error: "pid_required" } };
  if (row.status === "already_claimed") return { status: 409, body: { error: "already_claimed", claimed: claimView(row) } };
  if (row.status !== "ok") return { status: 409, body: { error: row.status } };
  return { status: 200, body: claimView(row) };
}
