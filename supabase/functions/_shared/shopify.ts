// GraphQL Admin API client, cost aware (req 2.2.4: GraphQL only).
//
// Shopify rate-limits the GraphQL Admin API by calculated query cost (leaky bucket of cost points per app and
// store). Every answer carries extensions.cost { requestedQueryCost, actualQueryCost, throttleStatus
// { maximumAvailable, currentlyAvailable, restoreRate } }; a request over the bucket gets a GraphQL error with
// extensions.code THROTTLED (often with HTTP 200), a single query may cost at most 1000 points
// (MAX_COST_EXCEEDED). Source: https://shopify.dev/docs/api/admin-graphql/latest#rate-limits (version 2026-10).
//
// ShopifyClient keeps the last throttleStatus it saw and, before sending, waits until the bucket should hold
// the request's estimated cost (restoreRate points per second). Retries:
//   - HTTP 429 and THROTTLED: always (Shopify did not run the request), after the computed wait;
//   - HTTP 5xx, network errors and timeouts: only for idempotent requests (queries, metafieldsSet). For a
//     non-idempotent mutation the outcome is unknown, so the error is thrown with unknownOutcome = true and the
//     caller recovers by looking the object up (see _shared/discounts.ts: the cohort discount is found by its
//     first code, bulk-added codes are matched by code);
//   - 401/403, MAX_COST_EXCEEDED and other GraphQL errors: never.
// shopifyGraphql() keeps the Update 1 signature (idempotent by default).

import type { FetchFn } from "./tokens.ts";

export const SHOPIFY_API_VERSION = "2026-10";

export class ShopifyGraphqlError extends Error {
  status: number;
  errors: unknown;
  unknownOutcome: boolean;
  constructor(message: string, status: number, errors: unknown, unknownOutcome = false) {
    super(message);
    this.status = status;
    this.errors = errors;
    this.unknownOutcome = unknownOutcome;
  }
}

export interface GraphqlOptions {
  fetch?: FetchFn;
  apiVersion?: string;
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  timeoutMs?: number;          // per HTTP attempt; aborts the fetch
}

export interface RequestOptions {
  estimatedCost?: number;      // points this request is expected to cost (default 10)
  idempotent?: boolean;        // default true; false for mutations that create things
}

interface ThrottleStatus {
  maximumAvailable: number;
  currentlyAvailable: number;
  restoreRate: number;
}

// deno-lint-ignore no-explicit-any
type GqlBody = { data?: any; errors?: any[]; extensions?: { cost?: { requestedQueryCost?: number; actualQueryCost?: number; throttleStatus?: ThrottleStatus } } };

/** Wait after a THROTTLED answer: time to restore the deficit, else exponential backoff. */
export function throttleWaitMs(body: GqlBody, attempt: number): number {
  const cost = body.extensions?.cost;
  const ts = cost?.throttleStatus;
  if (ts && cost?.requestedQueryCost && ts.restoreRate > 0) {
    const deficit = cost.requestedQueryCost - ts.currentlyAvailable;
    if (deficit > 0) return Math.min(Math.ceil((deficit / ts.restoreRate) * 1000) + 100, 10_000);
  }
  return Math.min(500 * 2 ** attempt, 8_000);
}

export interface Bucket {
  available: number;
  maximum: number;
  restoreRate: number;
  at: number;                  // ms, when `available` was observed
}

/** Points expected in the bucket at `now` (restored linearly, capped at the maximum). */
export function projectedAvailable(b: Bucket, now: number): number {
  return Math.min(b.maximum, b.available + Math.max(0, now - b.at) / 1000 * b.restoreRate);
}

/** Wait before sending a request of `cost` points given the last bucket state (0 when unknown or enough). */
export function preWaitMs(b: Bucket | null, cost: number, now: number): number {
  if (!b || b.restoreRate <= 0) return 0;
  const need = Math.min(cost, b.maximum) - projectedAvailable(b, now);
  return need > 0 ? Math.min(Math.ceil((need / b.restoreRate) * 1000) + 50, 10_000) : 0;
}

export class ShopifyClient {
  readonly shop: string;
  private token: string;
  private o: Required<Omit<GraphqlOptions, "timeoutMs">> & { timeoutMs?: number };
  bucket: Bucket | null = null;
  /** Diagnostics for tests and logs. */
  stats = { requests: 0, retries: 0, throttled: 0, waitedMs: 0, costSpent: 0 };

  constructor(shop: string, accessToken: string, opts: GraphqlOptions = {}) {
    this.shop = shop;
    this.token = accessToken;
    this.o = {
      fetch: opts.fetch ?? ((i: string, init?: RequestInit) => fetch(i, init)),
      apiVersion: opts.apiVersion ?? SHOPIFY_API_VERSION,
      maxRetries: opts.maxRetries ?? 4,
      sleep: opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))),
      now: opts.now ?? (() => Date.now()),
      timeoutMs: opts.timeoutMs,
    };
  }

  private async wait(ms: number) {
    if (ms <= 0) return;
    this.stats.waitedMs += ms;
    await this.o.sleep(ms);
  }

  private observe(body: GqlBody) {
    const c = body.extensions?.cost;
    const ts = c?.throttleStatus;
    if (ts && Number.isFinite(ts.currentlyAvailable)) {
      this.bucket = { available: ts.currentlyAvailable, maximum: ts.maximumAvailable, restoreRate: ts.restoreRate, at: this.o.now() };
    }
    if (c?.actualQueryCost) this.stats.costSpent += c.actualQueryCost;
  }

  // deno-lint-ignore no-explicit-any
  async request<T = any>(query: string, variables: Record<string, unknown> = {}, ro: RequestOptions = {}): Promise<T> {
    const cost = ro.estimatedCost ?? 10;
    const idempotent = ro.idempotent ?? true;
    const url = `https://${this.shop}/admin/api/${this.o.apiVersion}/graphql.json`;

    for (let attempt = 0; ; attempt++) {
      await this.wait(preWaitMs(this.bucket, cost, this.o.now()));
      this.stats.requests++;
      let res: Response;
      try {
        res = await this.o.fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": this.token },
          body: JSON.stringify({ query, variables }),
          ...(this.o.timeoutMs ? { signal: AbortSignal.timeout(this.o.timeoutMs) } : {}),
        });
      } catch (e) {
        // Network error or timeout: Shopify may or may not have run it.
        if (!idempotent) throw new ShopifyGraphqlError(`shopify network error: ${(e as Error)?.message}`, 0, null, true);
        if (attempt >= this.o.maxRetries) throw new ShopifyGraphqlError(`shopify network error: ${(e as Error)?.message}`, 0, null);
        this.stats.retries++;
        await this.wait(Math.min(500 * 2 ** attempt, 8_000));
        continue;
      }
      if (res.status === 429 || res.status >= 500) {
        const unknown = res.status >= 500;
        if (unknown && !idempotent) throw new ShopifyGraphqlError(`shopify http ${res.status}`, res.status, null, true);
        if (attempt >= this.o.maxRetries) throw new ShopifyGraphqlError(`shopify http ${res.status}`, res.status, null);
        if (res.status === 429) this.stats.throttled++;
        this.stats.retries++;
        const ra = Number(res.headers.get("Retry-After"));
        await this.wait(Number.isFinite(ra) && ra > 0 ? ra * 1000 : Math.min(500 * 2 ** attempt, 8_000));
        continue;
      }
      if (res.status === 401 || res.status === 403) {
        throw new ShopifyGraphqlError(`shopify http ${res.status}`, res.status, null);
      }
      const body = await res.json() as GqlBody;
      this.observe(body);
      const codes = (body.errors ?? []).map((e) => e?.extensions?.code);
      if (codes.includes("THROTTLED")) {
        this.stats.throttled++;
        if (attempt >= this.o.maxRetries) throw new ShopifyGraphqlError("throttled", 429, body.errors);
        this.stats.retries++;
        await this.wait(throttleWaitMs(body, attempt));
        continue;
      }
      if (codes.includes("MAX_COST_EXCEEDED")) throw new ShopifyGraphqlError("max_cost_exceeded", 400, body.errors);
      if (!res.ok || (body.errors && body.errors.length && !body.data)) {
        throw new ShopifyGraphqlError("graphql error", res.status, body.errors ?? null);
      }
      return body.data as T;
    }
  }
}

/** Update 1 helper (idempotent requests). */
// deno-lint-ignore no-explicit-any
export async function shopifyGraphql<T = any>(
  shop: string, accessToken: string, query: string, variables: Record<string, unknown> = {}, opts: GraphqlOptions = {},
): Promise<T> {
  return await new ShopifyClient(shop, accessToken, opts).request<T>(query, variables);
}

export interface UserError { field?: string[] | null; code?: string | null; message: string }

/** userErrors of a mutation payload, as one Error (or null when there are none). */
export function userErrorsOf(payload: { userErrors?: UserError[] } | null | undefined): Error | null {
  const errs = payload?.userErrors ?? [];
  if (!errs.length) return null;
  const e = new Error(`user_errors: ${errs.map((u) => `${u.code ?? ""} ${(u.field ?? []).join(".")} ${u.message}`.trim()).join("; ")}`);
  (e as Error & { userErrors: UserError[] }).userErrors = errs;
  return e;
}

export const SHOP_PROFILE_QUERY = `query ShoperksShopProfile { shop { id name currencyCode ianaTimezone plan { partnerDevelopment } } }`;
