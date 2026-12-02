// Edge function `admin` (SCOPE 3 auth details, 6.1). Reached as /api/admin/* on shoperks.in through
// a Vercel rewrite, so the SPA's fetch is same-origin and App Bridge attaches the ID token.
//
// Every request: verify the ID token (shop comes only from the token's dest), upsert the shop
// session row. /bootstrap also makes sure an expiring offline token exists (token exchange) and the
// shop profile is stored, then returns everything the first paint needs in one response.
//
// Other admin endpoints (WP4, WP6, WP8 and later) register in `routes` with the same context.

import type { BackendDb } from "../_shared/db.ts";
import { MisconfiguredEnvError, type ShoperksEnv } from "../_shared/env.ts";
import { errorJson, json, logError, subPath } from "../_shared/http.ts";
import { bearerToken, IdTokenError, verifyIdToken } from "../_shared/idtoken.ts";
import { SHOP_PROFILE_QUERY, ShopifyGraphqlError, shopifyGraphql } from "../_shared/shopify.ts";
import type { FetchFn, TokenService } from "../_shared/tokens.ts";
import { missingScopes } from "../_shared/tokens.ts";
import { hostRoutes, syncBanner } from "./host.ts";
import { advertiserRoutes } from "./advertiser.ts";
import { liftRoutes } from "./lift.ts";

export interface AdminDeps {
  db: BackendDb;
  tokens: () => Promise<TokenService>;
  apiKey: string;
  apiSecret: string;
  requiredScopes?: string;      // U1: "" ; U2: "read_orders"
  fetch?: FetchFn;              // for Shopify GraphQL (tests inject a fake)
  nowSec?: () => number;
  allowedOrigins?: string[];
  /** From SUPABASE_URL + SHOPERKS_ENV (_shared/env.ts). Decides the metafield `env` key. Default "prod". */
  env?: ShoperksEnv;
}

export interface AdminContext {
  req: Request;
  url: URL;
  shop: string;
  shopId: number;
  idToken: string;
  /** Shopify staff user id from the ID token `sub` (digits only), or null. Recorded on legal acceptances (WP8). */
  userId: string | null;
  session: { shopId: number; reinstalled: boolean; hasProfile: boolean };
  deps: AdminDeps;
  /** Lazily obtains (exchanging or refreshing if needed) an access token for Admin API calls. */
  accessToken: (forceExchange?: boolean) => Promise<string>;
  // deno-lint-ignore no-explicit-any
  graphql: <T = any>(query: string, variables?: Record<string, unknown>) => Promise<T>;
  body: () => Promise<Record<string, unknown>>;
}

export type Route = (ctx: AdminContext, params: Record<string, string>) => Promise<Response>;

const MAX_BODY = 16_384;

const INVALID_SESSION_HEADERS = { "X-Shopify-Retry-Invalid-Session-Request": "1" };

export async function bootstrapRoute(ctx: AdminContext): Promise<Response> {
  const { db } = ctx.deps;
  const required = ctx.deps.requiredScopes ?? "";
  try {
    await ctx.accessToken();
  } catch (e) {
    // Degrade: the dashboard still renders from our DB. The next request retries the exchange.
    logError("bootstrap token exchange failed", e, { shopId: ctx.shopId });
  }
  if (!ctx.session.hasProfile) {
    try {
      const d = await ctx.graphql<{
        shop: { id: string; name: string; currencyCode: string; ianaTimezone: string; plan?: { partnerDevelopment?: boolean } };
      }>(SHOP_PROFILE_QUERY);
      await db.setProfile(ctx.shopId, {
        gid: d.shop.id, name: d.shop.name, currency: d.shop.currencyCode, timezone: d.shop.ianaTimezone,
        isDevStore: d.shop.plan?.partnerDevelopment === true,
      });
    } catch (e) {
      logError("bootstrap shop profile failed", e, { shopId: ctx.shopId });
    }
  }
  // Banner opt-in metafield (review H1, L7): re-synced on every first open, after a reinstall, when the
  // live state changed outside the admin, or once a day. Best effort; never blocks the dashboard.
  await syncBanner(ctx);
  const data = await db.adminBootstrap(ctx.shopId);
  const granted = String(data.grantedScopes ?? "");
  const { token: _token, grantedScopes: _g, ...rest } = data;
  const s = (rest.summary30d ?? {}) as Record<string, number>;
  return json({
    ...rest,
    // Same rate rules as api/lib/metrics.ts: 0..1, 4 decimals, null when the denominator is 0.
    summary30d: { ...s, clickRate: rate(s.clicks, s.impressions), claimRate: rate(s.claims, s.clicks) },
    scopes: { granted: granted.split(",").map((x) => x.trim()).filter(Boolean), missing: missingScopes(granted, required) },
  });
}

function rate(n: number | undefined, d: number | undefined): number | null {
  return d ? Math.round(((n ?? 0) / d) * 10000) / 10000 : null;
}

export const routes: Record<string, Route> = {
  "GET /bootstrap": bootstrapRoute,
  ...hostRoutes,
  ...advertiserRoutes,
  ...liftRoutes,
};

function match(method: string, path: string, table: Record<string, Route>): { route: Route; params: Record<string, string> } | null {
  for (const [key, route] of Object.entries(table)) {
    const [m, pattern] = key.split(" ");
    if (m !== method) continue;
    const names: string[] = [];
    const re = new RegExp("^" + pattern.replace(/:([a-zA-Z]+)/g, (_s, n) => { names.push(n); return "([^/]+)"; }) + "$");
    const hit = re.exec(path);
    if (hit) {
      try {
        return { route, params: Object.fromEntries(names.map((n, i) => [n, decodeURIComponent(hit[i + 1])])) };
      } catch {
        return null; // malformed %-escape: 404, not an uncaught exception (review L6)
      }
    }
  }
  return null;
}

function cors(req: Request, deps: AdminDeps): Record<string, string> {
  const origin = req.headers.get("origin");
  const allowed = deps.allowedOrigins ?? ["https://www.shoperks.in"];
  if (!origin || !allowed.includes(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Expose-Headers": "X-Shopify-Retry-Invalid-Session-Request",
    Vary: "Origin",
  };
}

export async function handleAdmin(req: Request, deps: AdminDeps, table: Record<string, Route> = routes): Promise<Response> {
  const corsHeaders = cors(req, deps);
  const withCors = (r: Response) => {
    for (const [k, v] of Object.entries(corsHeaders)) r.headers.set(k, v);
    return r;
  };
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });

  const url = new URL(req.url);
  const path = subPath(url.pathname, "admin");
  const found = match(req.method, path, table);
  if (!found) return withCors(errorJson("not_found", 404));

  let verified;
  try {
    verified = await verifyIdToken(bearerToken(req.headers.get("authorization")), {
      apiKey: deps.apiKey, apiSecret: deps.apiSecret, nowSec: deps.nowSec?.(),
    });
  } catch (e) {
    if (e instanceof IdTokenError) return withCors(errorJson("invalid_session", 401, INVALID_SESSION_HEADERS));
    throw e;
  }

  try {
    const session = await deps.db.sessionUpsert(verified.shop);
    let cached: string | null = null;
    const accessToken = async (forceExchange = false) => {
      if (cached && !forceExchange) return cached;
      const t = await (await deps.tokens()).getAccessToken(verified.shop, session.shopId, {
        idToken: verified.raw, requiredScopes: deps.requiredScopes ?? "", forceExchange,
      });
      cached = t.accessToken;
      return cached;
    };
    const ctx: AdminContext = {
      req, url, shop: verified.shop, shopId: session.shopId, idToken: verified.raw, deps, session,
      userId: typeof verified.claims.sub === "string" && /^[0-9]{1,20}$/.test(verified.claims.sub) ? verified.claims.sub : null,
      accessToken,
      graphql: async (query, variables = {}) => {
        try {
          return await shopifyGraphql(verified.shop, await accessToken(), query, variables, { fetch: deps.fetch });
        } catch (e) {
          // Stored token revoked (reinstall with a lost uninstall webhook, or revoked by Shopify): get a
          // new one by token exchange with this request's ID token, once, and retry (review M4).
          if (!(e instanceof ShopifyGraphqlError) || e.status !== 401) throw e;
          return await shopifyGraphql(verified.shop, await accessToken(true), query, variables, { fetch: deps.fetch });
        }
      },
      body: async () => {
        const raw = await req.text();
        if (raw.length > MAX_BODY) throw new Error("body_too_large");
        if (!raw) return {};
        const v = JSON.parse(raw);
        if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error("invalid_body");
        return v;
      },
    };
    return withCors(await found.route(ctx, found.params));
  } catch (e) {
    if (e instanceof MisconfiguredEnvError) {
      logError("admin misconfigured env: metafield writes refused", e, { path });
      return withCors(errorJson("misconfigured_env", 500));
    }
    logError("admin error", e, { path });
    return withCors(errorJson("internal_error", 500));
  }
}
