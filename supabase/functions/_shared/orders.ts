// Order webhooks, just-in-time host order lookup and the reconcile job's order reader (WP10, SCOPE_U2 3.5,
// SCOPE 7.4). Pure helpers plus thin RPC wrappers; every write is one SQL call (fn_order_apply, fn_refund_apply).
//
// Privacy (PCD Level 1): the webhook receipt is stored only after scrubWebhookBody(), which keeps an allowlist of
// non-personal fields and replaces landing_site by {"sp": <our 16 hex token>|null}. The raw landing URL (which can
// carry other tools' parameters) is never stored or logged. include_fields in the toml already limits the payload;
// the allowlist makes that hold even if include_fields were dropped.

import type { Rpc } from "./db.ts";
import type { ShopifyClient } from "./shopify.ts";

export const ORDER_TOPICS = ["orders/create", "orders/paid", "orders/cancelled"] as const;
export const REFUND_TOPIC = "refunds/create";
const SP_RE = /^[0-9a-f]{16}$/;

/** Same formula as api/lib/handlers.ts publicId (the portal's order id). */
export function publicId(storeType: string, orderId: string, storeId: string): string {
  return btoa(`${storeType}:${orderId}:${storeId}`).replaceAll("=", "").replaceAll("+", "-").replaceAll("/", "_");
}

/**
 * The Shoperks serve token from a landing URL: `sp` in the query, or inside an encoded `redirect` parameter
 * (/discount/CODE?redirect=%2F%3Fsp%3Dabc, the auto-apply link). Accepts only ^[0-9a-f]{16}$.
 */
export function extractSp(url: unknown, depth = 0): string | null {
  if (typeof url !== "string" || !url || url.length > 4096 || depth > 2) return null;
  let u: URL;
  try {
    u = new URL(url, "https://x/");
  } catch {
    return null;
  }
  const sp = u.searchParams.get("sp");
  if (sp && SP_RE.test(sp)) return sp;
  const redirect = u.searchParams.get("redirect");
  return redirect ? extractSp(redirect, depth + 1) : null;
}

type Body = Record<string, unknown>;
const ORDER_KEEP = ["id", "admin_graphql_api_id", "created_at", "currency", "total_price", "current_total_price",
  "financial_status", "cancelled_at"];

/** Allowlisted copy of a webhook body for storage (before fn_webhook_receive). Other topics pass through. */
export function scrubWebhookBody(topic: string, body: Body): Body {
  if ((ORDER_TOPICS as readonly string[]).includes(topic)) {
    const out: Body = {};
    for (const k of ORDER_KEEP) if (k in body) out[k] = body[k];
    out.discount_codes = Array.isArray(body.discount_codes)
      ? body.discount_codes.slice(0, 20).map((d) => {
        const x = (d ?? {}) as Body;
        return { code: String(x.code ?? "").slice(0, 100), amount: x.amount ?? null, type: x.type ?? null };
      })
      : [];
    const ls = body.landing_site;
    out.landing_site = { sp: typeof ls === "object" && ls !== null ? spOf(ls as Body) : extractSp(ls) };
    return out;
  }
  if (topic === REFUND_TOPIC) {
    return {
      id: body.id ?? null,
      order_id: body.order_id ?? null,
      created_at: body.created_at ?? null,
      transactions: Array.isArray(body.transactions)
        ? body.transactions.slice(0, 50).map((t) => {
          const x = (t ?? {}) as Body;
          return { amount: x.amount ?? null, kind: x.kind ?? null, status: x.status ?? null, currency: x.currency ?? null };
        })
        : [],
    };
  }
  return body;
}

function spOf(o: Body): string | null {
  const sp = o.sp;
  return typeof sp === "string" && SP_RE.test(sp) ? sp : null;
}

export interface NormalizedOrder {
  id: string;
  pid: string;
  createdAt: string | null;
  currency: string | null;
  totalPrice: string | null;
  currentTotalPrice: string | null;
  financialStatus: string | null;
  cancelledAt: string | null;
  discountCodes: { code: string; amount: string | null }[];
  sp: string | null;
  refunds?: { id: string; amount: string; createdAt: string | null }[];
}

const ID_RE = /^[1-9][0-9]{0,18}$/;
const str = (v: unknown) => (v === null || v === undefined || v === "" ? null : String(v));

/** Webhook order body (stored, scrubbed) -> fn_order_apply input. Null if it has no usable id. */
export function normalizeWebhookOrder(shop: string, b: Body): NormalizedOrder | null {
  // admin_graphql_api_id is a string, so it keeps every digit (JSON numbers above 2^53 do not).
  const gidTail = typeof b.admin_graphql_api_id === "string" ? b.admin_graphql_api_id.match(/^gid:\/\/shopify\/Order\/(\d+)$/)?.[1] : null;
  const id = gidTail ?? str(b.id);
  if (!id || !ID_RE.test(id)) return null;
  const ls = b.landing_site;
  return {
    id,
    pid: publicId("shopify", id, shop),
    createdAt: str(b.created_at),
    currency: str(b.currency),
    totalPrice: str(b.total_price),
    currentTotalPrice: str(b.current_total_price),
    financialStatus: str(b.financial_status)?.toLowerCase() ?? null,
    cancelledAt: str(b.cancelled_at),
    discountCodes: (Array.isArray(b.discount_codes) ? b.discount_codes : []).map((d) => {
      const x = (d ?? {}) as Body;
      return { code: String(x.code ?? ""), amount: str(x.amount) };
    }).filter((d) => d.code),
    sp: typeof ls === "object" && ls !== null ? spOf(ls as Body) : extractSp(ls),
  };
}

/** Refund amount of a refunds/create body: successful refund transactions only. */
export function refundAmount(b: Body): number {
  let sum = 0;
  for (const t of Array.isArray(b.transactions) ? b.transactions : []) {
    const x = (t ?? {}) as Body;
    if (x.kind === "refund" && x.status === "success") {
      const a = Number(x.amount);
      if (Number.isFinite(a) && a > 0) sum += a;
    }
  }
  return Math.round(sum * 100) / 100;
}

export async function applyOrder(rpc: Rpc, shop: string, order: NormalizedOrder): Promise<Record<string, unknown>> {
  return (await rpc("fn_order_apply", { p_shop_domain: shop, p_order: order })) as Record<string, unknown>;
}

/** Webhook topic processing (called by _shared/webhook_process.ts, live and on retry). */
export async function processOrderTopic(rpc: Rpc, topic: string, shop: string, body: Body): Promise<"processed" | "ignored"> {
  if (topic === REFUND_TOPIC) {
    const refundId = str(body.id), orderId = str(body.order_id);
    if (!refundId || !ID_RE.test(refundId) || !orderId || !ID_RE.test(orderId)) return "ignored";
    const r = await rpc("fn_refund_apply", {
      p_shop_domain: shop, p_order_id: orderId, p_refund_id: refundId, p_amount: refundAmount(body),
      p_created_at: str(body.created_at),
    }) as Record<string, unknown>;
    return r?.ignored ? "ignored" : "processed";
  }
  const order = normalizeWebhookOrder(shop, body);
  if (!order) return "ignored";
  const r = await applyOrder(rpc, shop, order);
  return r?.ignored ? "ignored" : "processed";
}

// ------------------------------------------------------------------------------------------------
// GraphQL (Admin API 2026-10). Order fields checked on https://shopify.dev/docs/api/admin-graphql/latest/queries/order:
// id, legacyResourceId, createdAt, displayFinancialStatus (OrderDisplayFinancialStatus), cancelledAt,
// currentTotalPriceSet / totalPriceSet (MoneyBag), discountCodes [String!]!, refunds, customerJourneySummary.
// read_orders gives the last 60 days, enough for the 2 s claim lookup and the 48 h reconcile window.
// ------------------------------------------------------------------------------------------------

export const ORDER_JIT_QUERY = `query ShoperksOrderCheck($id: ID!) {
  order(id: $id) { id legacyResourceId createdAt displayFinancialStatus cancelledAt
    currentTotalPriceSet { shopMoney { amount currencyCode } } }
}`;

export const ORDERS_RECONCILE_QUERY = `query ShoperksReconcile($q: String!, $after: String) {
  orders(first: 50, after: $after, query: $q, sortKey: UPDATED_AT) {
    nodes { id legacyResourceId createdAt updatedAt displayFinancialStatus cancelledAt discountCodes
      totalPriceSet { shopMoney { amount currencyCode } }
      currentTotalPriceSet { shopMoney { amount currencyCode } }
      refunds(first: 10) { id createdAt totalRefundedSet { shopMoney { amount } } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

// deno-lint-ignore no-explicit-any
type Gql = any;

/** GraphQL order node -> fn_order_apply input (financial status lower-cased like the webhook field). */
export function normalizeGraphqlOrder(shop: string, n: Gql): NormalizedOrder | null {
  const id = str(n?.legacyResourceId) ?? str(String(n?.id ?? "").split("/").pop());
  if (!id || !ID_RE.test(id)) return null;
  const total = n.totalPriceSet?.shopMoney ?? n.currentTotalPriceSet?.shopMoney ?? {};
  return {
    id,
    pid: publicId("shopify", id, shop),
    createdAt: str(n.createdAt),
    currency: str(total.currencyCode ?? n.currentTotalPriceSet?.shopMoney?.currencyCode),
    totalPrice: str(total.amount),
    currentTotalPrice: str(n.currentTotalPriceSet?.shopMoney?.amount),
    financialStatus: str(n.displayFinancialStatus)?.toLowerCase() ?? null,
    cancelledAt: str(n.cancelledAt),
    discountCodes: (Array.isArray(n.discountCodes) ? n.discountCodes : []).map((code: unknown) => ({ code: String(code), amount: null })),
    sp: extractSp(n.customerJourneySummary?.firstVisit?.landingPage ?? null),
    refunds: (Array.isArray(n.refunds) ? n.refunds : []).map((r: Gql) => ({
      id: String(r?.id ?? "").split("/").pop() ?? "",
      amount: String(r?.totalRefundedSet?.shopMoney?.amount ?? "0"),
      createdAt: str(r?.createdAt),
    })).filter((r: { id: string }) => ID_RE.test(r.id)),
  };
}

/** Just-in-time lookup of the host's order (claim path, 2 s budget set by the caller). Null when not found. */
export async function lookupHostOrder(c: ShopifyClient, shop: string, orderId: string): Promise<NormalizedOrder | null> {
  if (!ID_RE.test(orderId)) return null;
  const d = await c.request(ORDER_JIT_QUERY, { id: `gid://shopify/Order/${orderId}` }, { estimatedCost: 5 });
  const n = d?.order;
  if (!n) return null;
  const o = normalizeGraphqlOrder(shop, { ...n, refunds: [] });
  return o && o.id === orderId ? { ...o, discountCodes: [], sp: null } : null;
}

/** Orders updated since `since` (reconcile), at most maxPages x 50. */
export async function readUpdatedOrders(c: ShopifyClient, shop: string, since: Date, maxPages = 4):
  Promise<{ orders: NormalizedOrder[]; complete: boolean; lastUpdatedAt: string | null }> {
  const q = `updated_at:>='${since.toISOString()}'`;
  const orders: NormalizedOrder[] = [];
  let after: string | null = null;
  let lastUpdatedAt: string | null = null;
  for (let page = 0; page < maxPages; page++) {
    const d = await c.request(ORDERS_RECONCILE_QUERY, { q, after }, { estimatedCost: 400 });
    const conn = d?.orders;
    for (const n of conn?.nodes ?? []) {
      const o = normalizeGraphqlOrder(shop, n);
      if (o) orders.push(o);
      if (n?.updatedAt) lastUpdatedAt = String(n.updatedAt);
    }
    if (!conn?.pageInfo?.hasNextPage) return { orders, complete: true, lastUpdatedAt };
    after = conn.pageInfo.endCursor;
  }
  return { orders, complete: false, lastUpdatedAt };
}
