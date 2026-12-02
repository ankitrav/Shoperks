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
}

/** Just-in-time lookup: the host's order by numeric id, or null. index.ts wires it to TokenService + GraphQL. */
export type OrderLookup = (host: { id: number; domain: string }, orderId: string) => Promise<HostOrderFacts | null>;

export const JIT_LIMIT: readonly [number, number] = [1, 60];   // one Admin API lookup per pid per minute
export const JIT_TIMEOUT_MS = 2_000;
export const RETRY_AFTER_S = 4;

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

/**
 * null: the claim may go ahead. Otherwise the answer to return:
 *   409 {error:"order_unverified", retryAfter} while the order cannot be confirmed yet (portal retries);
 *   409 {error:"not_available"} when the host cannot verify orders at all (no read_orders granted).
 */
export async function uniqueCodeGate(
  rpc: Rpc, ctx: OfferContext, dealId: number, pid: string, lookup?: OrderLookup,
  rateOk?: (key: string, limit: readonly [number, number]) => Promise<boolean>,
): Promise<GateResult | null> {
  const cand = (ctx.candidates ?? []).find((c) => Number(c.dealId) === dealId);
  if (!cand || cand.codeMode !== "unique") return null;
  const host = ctx.host;
  if (!host || !ctx.order) return { status: 404, body: { error: "deal_not_available" } };
  if (ctx.hostOrder) return null;
  if (await rpc("fn_host_order_verified", { p_pid: pid, p_host_shop_id: host.id }) === true) return null;

  if (await rpc("fn_shop_has_scope", { p_shop_id: host.id, p_scope: "read_orders" }) !== true) {
    return { status: 409, body: { error: "not_available" } };
  }
  const unverified: GateResult = { status: 409, body: { error: "order_unverified", retryAfter: RETRY_AFTER_S } };
  if (!lookup) return unverified;
  if (rateOk && !(await rateOk(`jit:${pid}`, JIT_LIMIT))) return unverified;

  let facts: HostOrderFacts | null = null;
  try {
    facts = await withTimeout(lookup({ id: host.id, domain: host.domain }, String(ctx.order.orderId)), JIT_TIMEOUT_MS);
  } catch (_e) {
    facts = null;   // token missing, Shopify down, timeout: the buyer retries; the webhook usually lands meanwhile
  }
  if (!facts || facts.pid !== pid) return unverified;
  await rpc("fn_order_apply", { p_shop_domain: host.domain, p_order: { ...facts, discountCodes: [], sp: null } });
  return (await rpc("fn_host_order_verified", { p_pid: pid, p_host_shop_id: host.id }) === true) ? null : unverified;
}
