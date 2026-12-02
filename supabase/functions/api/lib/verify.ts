// Verified host orders for unique codes (WP10, SCOPE_U2 3.5, closes review M5 for unique codes).
// A unique code is issued only for an order the host's own store confirmed: its signed orders/create webhook
// (t_host_order), or, when the webhook is late, a just-in-time Admin API lookup on the HOST store with the
// host's token (2 s budget, at most once per pid per minute). A made-up pid has no such order and never gets a
// unique code, however often it retries. Shared-code (legacy) deals are unchanged.
//
// Called by handleClaim before the claim RPC. With fn_claim_offer_v2 (017, WP18) the same rule is also enforced
// in SQL (p_require_verified); this gate keeps the JIT lookup and the retry answer in one place.
import type { OfferContext } from "./selection.ts";

type Rpc = (fn: string, args: Record<string, unknown>) => Promise<unknown>;

/** Host order facts in fn_order_apply's input shape (see _shared/orders.ts NormalizedOrder). */
export interface HostOrderFacts {
  id: string;
  pid: string;
  createdAt?: string | null;
  currency?: string | null;
  totalPrice?: string | null;
}

/** Just-in-time lookup: the host's order by numeric id, or null. index.ts wires it to TokenService + GraphQL. */
export type OrderLookup = (host: { id: number; domain: string }, orderId: string) => Promise<HostOrderFacts | null>;

export const JIT_LIMIT: readonly [number, number] = [1, 60];   // one Admin API lookup per pid per minute
export const JIT_TIMEOUT_MS = 2_000;
export const RETRY_AFTER_S = 4;
/** Same cap as fn_host_order_state (022): an older host order never unlocks a unique code. */
export const MAX_ORDER_AGE_DAYS = 30;

/**
 * Review U2 H2 (fail safe). The Thank You page order id is assumed to equal the webhook/Admin API Order id (STAGING
 * U2-1). If that ever fails on a real store, no claim is verified by the webhook (the pids differ), and the JIT lookup
 * of that id could find a DIFFERENT order. A found order is trusted only when it is recent and, when the portal knows
 * the amount in the same currency, its total matches (the Thank You amount is rounded to whole units). Every refusal
 * is logged as host_order_mismatch, so a systematic id mismatch shows up in the logs on the first real claims.
 */
export function jitFactsMatch(
  facts: HostOrderFacts, order: { amount?: number | null; currency?: string | null } | null, nowMs = Date.now(),
): null | "stale" | "amount" | "no_created_at" {
  const created = facts.createdAt ? Date.parse(facts.createdAt) : NaN;
  if (!Number.isFinite(created)) return "no_created_at";
  if (nowMs - created > MAX_ORDER_AGE_DAYS * 86_400_000) return "stale";
  const amount = order?.amount == null ? null : Number(order.amount);
  const total = facts.totalPrice == null ? NaN : Number(facts.totalPrice);
  if (amount !== null && Number.isFinite(amount) && amount > 0 && Number.isFinite(total) && order?.currency && facts.currency
      && order.currency.toUpperCase() === facts.currency.toUpperCase() && Math.abs(total - amount) > 1 + total * 0.01) {
    return "amount";
  }
  return null;
}

type Log = (line: string) => void;
const defaultLog: Log = (line) => console.warn(line);
/** One JSON line, no buyer data: the host shop id and a reason code only. */
export function logMismatch(hostShopId: number, reason: string, log: Log = defaultLog): void {
  log(JSON.stringify({ event: "host_order_mismatch", hostShopId, reason }));
}

export interface GateResult {
  status: number;
  body: Record<string, unknown>;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<null>((r) => { t = setTimeout(() => r(null), ms); }),
  ]).finally(() => { if (t) clearTimeout(t); });
}

/** WP18's hook shape (ClaimDeps.jitVerify): confirm the host order and store it; true when found. */
export type JitVerify = (o: {
  pid: string; hostShopId: number; shop: string; orderId: string; amount?: number | null; currency?: string | null;
}) => Promise<boolean>;

/**
 * Adapts WP10's OrderLookup (returns the order facts) to the JitVerify hook: a found order whose pid matches is
 * stored through fn_order_apply, exactly as the orders/create webhook would; any other answer is "not found".
 */
export function jitFromLookup(rpc: Rpc, lookup: OrderLookup, log?: Log): JitVerify {
  return async ({ pid, hostShopId, shop, orderId, amount, currency }) => {
    const facts = await lookup({ id: hostShopId, domain: shop }, orderId);
    if (!facts) {
      logMismatch(hostShopId, "jit_not_found", log);
      return false;
    }
    if (facts.pid !== pid) {
      logMismatch(hostShopId, "jit_other_order", log);
      return false;
    }
    const bad = jitFactsMatch(facts, { amount, currency });
    if (bad) {
      logMismatch(hostShopId, `jit_${bad}`, log);
      return false;
    }
    await rpc("fn_order_apply", { p_shop_domain: shop, p_order: { ...facts, discountCodes: [], sp: null } });
    return true;
  };
}

/**
 * null: the claim may go ahead. Otherwise the answer to return:
 *   409 {error:"order_unverified", retryAfter} while the order cannot be confirmed yet (portal retries);
 *   409 {error:"not_available"} when the host cannot verify orders at all (no read_orders granted).
 * The single just-in-time path (U2 integration): `jit` is ClaimDeps.jitVerify when given, otherwise the
 * RequestMeta.orderLookup adapted by jitFromLookup. Rate key "jit:<pid>" (1 per 60 s), 2 s budget, errors
 * and timeouts count as "not found". The order is trusted only once fn_host_order_verified says so.
 */
export async function uniqueCodeGate(
  rpc: Rpc, ctx: OfferContext, dealId: number, pid: string, jit?: JitVerify,
  rateOk?: (key: string, limit: readonly [number, number]) => Promise<boolean>,
): Promise<GateResult | null> {
  const cand = (ctx.candidates ?? []).find((c) => Number(c.dealId) === dealId);
  if (!cand || cand.codeMode !== "unique") return null;
  const host = ctx.host;
  if (!host || !ctx.order) return { status: 404, body: { error: "deal_not_available" } };
  // Review U2 M3: only a live host order unlocks a code; cancelled, voided, fully refunded or stale is final.
  const gone: GateResult = { status: 409, body: { error: "not_available" } };
  const hostState = (ctx.hostOrder as { state?: string } | null)?.state;
  if (ctx.hostOrder && (hostState === undefined || hostState === "verified")) return null;
  if (hostState === "cancelled" || hostState === "stale") return gone;
  const state = async () => String(await rpc("fn_host_order_state", { p_pid: pid, p_host_shop_id: host.id }) ?? "none");
  const s0 = await state();
  if (s0 === "verified") return null;
  if (s0 === "cancelled" || s0 === "stale") return gone;

  if (await rpc("fn_shop_has_scope", { p_shop_id: host.id, p_scope: "read_orders" }) !== true) {
    return { status: 409, body: { error: "not_available" } };
  }
  const unverified: GateResult = { status: 409, body: { error: "order_unverified", retryAfter: RETRY_AFTER_S } };
  if (!jit) return unverified;
  if (rateOk && !(await rateOk(`jit:${pid}`, JIT_LIMIT))) return unverified;

  let found: boolean | null = false;
  try {
    found = await withTimeout(
      jit({ pid, hostShopId: host.id, shop: host.domain, orderId: String(ctx.order.orderId),
            amount: ctx.order.amount ?? null, currency: ctx.order.currency ?? null }), JIT_TIMEOUT_MS);
  } catch (_e) {
    found = false;   // token missing, Shopify down: the buyer retries; the webhook usually lands meanwhile
  }
  if (!found) return unverified;
  const s1 = await state();
  if (s1 === "verified") return null;
  return s1 === "cancelled" || s1 === "stale" ? gone : unverified;
}
