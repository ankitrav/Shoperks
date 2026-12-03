// Shoperks runtime API v7 (v2 Update 2: claim v2, shop_click, unsubscribe; was v6 in Update 1): ingest, px (impression + editor preview ping), offers
// (competitor rule, host controls, fairness ranking, serve log), track (host stamp), claim (one per order).
// Thin Deno wrapper: all logic lives in ./lib (unit and DB tested under Node), all writes in SQL
// functions from supabase/migrations_v2_draft/010_metrics_rollup_offer_engine.sql.
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  type ClaimDeps, handleClaim, handleIngest, handleOffers, handlePx, handleTrack, handleUnsubscribe, ICON_URL, ipHashFrom, MAX_BODY, type Result,
  type Rpc,
} from "./lib/handlers.ts";
import { jitFromLookup, type OrderLookup } from "./lib/verify.ts";
import { importAesKey } from "../_shared/crypto.ts";
import { BackendDb } from "../_shared/db.ts";
import { lookupHostOrder } from "../_shared/orders.ts";
import { ShopifyClient } from "../_shared/shopify.ts";
import { parseScopes, TokenService } from "../_shared/tokens.ts";

// U2 (WP19): HMAC secret of the unsubscribe tokens in reminder emails (same value as in the jobs function).
const UNSUB_SECRET = Deno.env.get("UNSUB_SECRET");

// Salt for the IP hash used by the /ingest and /claim volume limits. Any secret value works; if
// IP_HASH_SALT is not set, JOBS_SECRET (already a secret on the project) is used.
const IP_SALT = Deno.env.get("IP_HASH_SALT") ?? Deno.env.get("JOBS_SECRET") ?? "shoperks";

// Gift icon the px beacon redirects to. Production keeps ICON_URL (shoperks.in); staging sets PORTAL_BASE to its
// own Vercel origin so the banner image never depends on the live website.
const PORTAL_BASE = (Deno.env.get("PORTAL_BASE") ?? "").replace(/\/+$/, "");
const PX_ICON_URL = /^https:\/\//.test(PORTAL_BASE) ? `${PORTAL_BASE}/gift-icon.png` : ICON_URL;

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

const rpc: Rpc = async (fn, args) => {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data;
};

// WP10: just-in-time host order lookup for unique-code claims (host token, 2 s, no retries). Only when the
// token secrets are set on this project; without them claims on unique deals wait for the webhook.
let tokenService: TokenService | null = null;
const orderLookup: OrderLookup | undefined = Deno.env.get("TOKEN_ENC_KEY") ? async (host, orderId) => {
  tokenService ??= new TokenService({
    db: new BackendDb(rpc), key: await importAesKey(Deno.env.get("TOKEN_ENC_KEY")),
    clientId: Deno.env.get("SHOPIFY_API_KEY")!, clientSecret: Deno.env.get("SHOPIFY_API_SECRET")!,
  });
  const t = await tokenService.getAccessToken(host.domain, host.id);
  if (!parseScopes(t.scopes).has("read_orders")) return null;
  const c = new ShopifyClient(host.domain, t.accessToken, { maxRetries: 0, timeoutMs: 2_000 });
  return await lookupHostOrder(c, host.domain, orderId);
} : undefined;
// WP18's ClaimDeps.jitVerify hook, wired to the same lookup (U2 integration): one JIT path in verify.ts.
const claimDeps: ClaimDeps = { jitVerify: orderLookup ? jitFromLookup(rpc, orderLookup) : undefined };

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

function respond(r: Result): Response {
  if (r.text !== undefined) {
    return new Response(r.text, { status: r.status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...CORS } });
  }
  if (r.location) {
    const location = r.location === ICON_URL ? PX_ICON_URL : r.location;
    return new Response(null, { status: r.status, headers: { Location: location, "Cache-Control": "no-store", ...CORS } });
  }
  return new Response(JSON.stringify(r.body ?? {}), {
    status: r.status,
    headers: { "Content-Type": "application/json", ...CORS },
  });
}

async function readBody(req: Request): Promise<Record<string, unknown> | null> {
  const raw = await req.text();
  if (raw.length > MAX_BODY) return null;
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? parsed : null;
  } catch {
    return null;
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api/, "") || "/";
  try {
    if (path === "/health") return respond({ status: 200, body: { ok: true, service: "shoperks-api", v: 7 } });
    if (path === "/px" && req.method === "GET") {
      return respond(await handlePx(rpc, url.searchParams, { ipHash: await ipHashFrom(req.headers, IP_SALT) }));
    }
    if (path === "/ingest" && req.method === "POST") {
      return respond(await handleIngest(rpc, await readBody(req), { ipHash: await ipHashFrom(req.headers, IP_SALT) }));
    }
    if (path === "/offers" && req.method === "GET") return respond(await handleOffers(rpc, url.searchParams));
    if (path === "/track" && req.method === "POST") return respond(await handleTrack(rpc, await readBody(req)));
    if (path === "/claim" && req.method === "POST") {
      return respond(await handleClaim(rpc, await readBody(req), { ipHash: await ipHashFrom(req.headers, IP_SALT) }, claimDeps));
    }
    if (path === "/unsubscribe" && req.method === "POST") {
      // RFC 8058 one-click: the token is in the URL; the form body (List-Unsubscribe=One-Click) is not needed.
      return respond(await handleUnsubscribe(rpc, url.searchParams.get("t"), { ipHash: await ipHashFrom(req.headers, IP_SALT) }, UNSUB_SECRET));
    }
    return respond({ status: 404, body: { error: "not found" } });
  } catch (e) {
    console.error("api error", { path, message: (e as Error).message });
    return respond({ status: 500, body: { error: "internal error" } });
  }
});
