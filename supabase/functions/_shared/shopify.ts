// Minimal GraphQL Admin API client with cost-aware retry (req 2.2.4: GraphQL only).
// Retries: HTTP 429/5xx and GraphQL THROTTLED errors, waiting for the bucket to refill based on
// extensions.cost.throttleStatus when present, otherwise exponential backoff.

import type { FetchFn } from "./tokens.ts";

export const SHOPIFY_API_VERSION = "2026-10";

export class ShopifyGraphqlError extends Error {
  status: number;
  errors: unknown;
  constructor(message: string, status: number, errors: unknown) {
    super(message);
    this.status = status;
    this.errors = errors;
  }
}

export interface GraphqlOptions {
  fetch?: FetchFn;
  apiVersion?: string;
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
}

interface ThrottleStatus {
  maximumAvailable: number;
  currentlyAvailable: number;
  restoreRate: number;
}

// deno-lint-ignore no-explicit-any
type GqlBody = { data?: any; errors?: any[]; extensions?: { cost?: { requestedQueryCost?: number; throttleStatus?: ThrottleStatus } } };

export function throttleWaitMs(body: GqlBody, attempt: number): number {
  const cost = body.extensions?.cost;
  const ts = cost?.throttleStatus;
  if (ts && cost?.requestedQueryCost && ts.restoreRate > 0) {
    const deficit = cost.requestedQueryCost - ts.currentlyAvailable;
    if (deficit > 0) return Math.min(Math.ceil((deficit / ts.restoreRate) * 1000) + 100, 10_000);
  }
  return Math.min(500 * 2 ** attempt, 8_000);
}

// deno-lint-ignore no-explicit-any
export async function shopifyGraphql<T = any>(
  shop: string, accessToken: string, query: string, variables: Record<string, unknown> = {}, opts: GraphqlOptions = {},
): Promise<T> {
  const f = opts.fetch ?? ((i: string, init?: RequestInit) => fetch(i, init));
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxRetries = opts.maxRetries ?? 4;
  const url = `https://${shop}/admin/api/${opts.apiVersion ?? SHOPIFY_API_VERSION}/graphql.json`;

  for (let attempt = 0; ; attempt++) {
    const res = await f(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": accessToken },
      body: JSON.stringify({ query, variables }),
    });
    if (res.status === 429 || res.status >= 500) {
      if (attempt >= maxRetries) throw new ShopifyGraphqlError(`shopify http ${res.status}`, res.status, null);
      const ra = Number(res.headers.get("Retry-After"));
      await sleep(Number.isFinite(ra) && ra > 0 ? ra * 1000 : Math.min(500 * 2 ** attempt, 8_000));
      continue;
    }
    if (res.status === 401 || res.status === 403) {
      throw new ShopifyGraphqlError(`shopify http ${res.status}`, res.status, null);
    }
    const body = await res.json() as GqlBody;
    const throttled = (body.errors ?? []).some((e) => e?.extensions?.code === "THROTTLED");
    if (throttled) {
      if (attempt >= maxRetries) throw new ShopifyGraphqlError("throttled", 429, body.errors);
      await sleep(throttleWaitMs(body, attempt));
      continue;
    }
    if (!res.ok || (body.errors && body.errors.length && !body.data)) {
      throw new ShopifyGraphqlError("graphql error", res.status, body.errors ?? null);
    }
    return body.data as T;
  }
}

export const SHOP_PROFILE_QUERY = `query ShoperksShopProfile { shop { id name currencyCode ianaTimezone plan { partnerDevelopment } } }`;
