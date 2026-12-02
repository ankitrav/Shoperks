// Local end-to-end server for Shoperks v2 Update 1. LOCAL ONLY: never talks to Supabase or Shopify.
//
//   /app/*           production SPA build (portal-site/app), SPA fallback
//   /api/admin/*     admin edge function handler (supabase/functions/admin/handler.ts) on Node
//   /api/px|ingest|offers|track|claim   public api handlers (supabase/functions/api/lib/handlers.ts)
//   /__e2e/token     fresh fake Shopify ID token for the e2e shop (signed with a test secret)
//   /__e2e/state     what the fake Shopify saw (metafield writes, token exchanges)
//   /__e2e/rollup    runs fn_metrics_rollup_tick() (the pg_cron job) once
//
// Database: PGHOST/PGPORT/PGDATABASE (e2e/run.sh starts Postgres 16 + pg_cron on 5438, db shoperks_e2e),
// rebuilt on start with builder A's harness (v1 schema + every migration) and seeded with fixtures.
// Run: node e2e/server.ts   (Node 22.18+, TypeScript via type stripping)
import { createServer, type IncomingMessage } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BackendDb } from "../supabase/functions/_shared/db.ts";
import { TokenService } from "../supabase/functions/_shared/tokens.ts";
import { handleAdmin } from "../supabase/functions/admin/handler.ts";
import {
  handleClaim, handleIngest, handleOffers, handlePx, handleTrack, type Result,
} from "../supabase/functions/api/lib/handlers.ts";
import { FAKE_API_KEY, FAKE_SECRET, idToken, testKey } from "../supabase/tests/lib/fixtures.ts";
import { newPool, PG_CONFIG, pgRpc, resetDb } from "../supabase/tests/lib/pg.ts";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, "../portal-site");
const PORT = Number(process.env.E2E_PORT ?? 4180);
export const E2E_SHOP = "e2e-glow-skin.myshopify.com";

if (/supabase/.test(PG_CONFIG.host)) throw new Error("refusing to run against Supabase");

await resetDb({ seed: false });
const pool = newPool(10);
// U2 (WP18): versioned buyer consent texts, needed by /claim v2 (inserted at publication in production).
await pool.query(readFileSync(resolve(here, "../docs/v2/compliance/t_legal_doc.sql"), "utf8"));
await pool.query(`do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobname) from cron.job where jobname like 'shoperks_%';
  end if; end $$`);

// Fixtures: five partner brands with one live deal each (INR). The e2e shop picks Skincare in onboarding.
const BRANDS: [string, string[], string][] = [
  ["Alpha Apparel", ["fashion_apparel"], "10% off handloom shirts"],
  ["Beta Botanicals", ["beauty_skincare"], "15% off face oils"],
  ["Gamma Gifts", ["beauty_makeup", "gifts"], "Free gift wrap and 12% off"],
  ["Delta Goods", [], "Rs 100 off anything"],
  ["Sunrise Tea", ["beverages"], "Free sample pack"],
];
for (const [i, [name, cats, tagline]] of BRANDS.entries()) {
  const slug = name.toLowerCase().replace(/[^a-z]+/g, "-");
  const b = await pool.query(
    `insert into t_partner_brand (store_type, store_identifier, name, website, categories, tagline, review_status)
     values ('shopify', $1, $2, $3, $4, $5, 'approved') returning id`,
    [`${slug}.myshopify.com`, name, `https://${slug}.example`, cats, tagline]);
  await pool.query(
    `insert into t_partner_deal (brand_id, code, title, description, valid_till, max_allocations, currency, code_mode)
     values ($1, $2, $3, $4, now() + interval '60 days', 1000, 'INR', 'shared')`,
    [b.rows[0].id, `E2E${i + 1}`, tagline, `${name}: ${tagline}`]);
}

const rpc = pgRpc(pool);
const db = new BackendDb(rpc);
const shopify = { exchanges: 0, metafields: [] as { value: string; namespace: string; key: string; ownerId: string }[] };
const fakeFetch = async (url: string, init?: RequestInit): Promise<Response> => {
  const body = JSON.parse(String(init?.body ?? "{}"));
  if (url.endsWith("/admin/oauth/access_token")) {
    shopify.exchanges++;
    return Response.json({ access_token: `shpat_e2e_${shopify.exchanges}`, expires_in: 3600,
      refresh_token: `shprt_e2e_${shopify.exchanges}`, refresh_token_expires_in: 7776000, scope: "" });
  }
  if (url.includes("/graphql.json")) {
    if (String(body.query).includes("metafieldsSet")) {
      shopify.metafields.push(...body.variables.metafields);
      return Response.json({ data: { metafieldsSet: { metafields: [{ id: "gid://shopify/Metafield/1" }], userErrors: [] } } });
    }
    return Response.json({ data: { shop: { id: "gid://shopify/Shop/777", name: "Glow Skin Co", currencyCode: "INR",
      ianaTimezone: "Asia/Kolkata", plan: { partnerDevelopment: false } } } });
  }
  return new Response("not found", { status: 404 });
};
const tokenService = new TokenService({ db, key: await testKey(), clientId: FAKE_API_KEY, clientSecret: FAKE_SECRET, fetch: fakeFetch });
const adminDeps = { db, tokens: async () => tokenService, apiKey: FAKE_API_KEY, apiSecret: FAKE_SECRET, fetch: fakeFetch };

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".png": "image/png", ".json": "application/json" };

async function readRaw(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

function apiResult(r: Result): Response {
  if (r.location) return new Response(null, { status: r.status, headers: { Location: r.location } });
  return Response.json(r.body ?? {}, { status: r.status });
}

async function route(url: URL, req: IncomingMessage, raw: Buffer): Promise<Response> {
  const p = url.pathname;
  if (p === "/__e2e/token") {
    return new Response(await idToken({ dest: `https://${E2E_SHOP}`, iss: `https://${E2E_SHOP}/admin`, exp: Math.floor(Date.now() / 1000) + 300 }));
  }
  if (p === "/__e2e/state") return Response.json(shopify);
  if (p === "/__e2e/rollup") return Response.json({ days: await rpc("fn_metrics_rollup_tick", {}) });
  if (p.startsWith("/api/admin/")) {
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
    return handleAdmin(new Request(url, { method: req.method, headers, body: raw.length ? raw : undefined }), adminDeps);
  }
  const body = () => { try { return JSON.parse(raw.toString() || "null"); } catch { return null; } };
  if (p === "/api/px") return apiResult(await handlePx(rpc, url.searchParams));
  if (p === "/api/ingest" && req.method === "POST") return apiResult(await handleIngest(rpc, body()));
  if (p === "/api/offers") return apiResult(await handleOffers(rpc, url.searchParams));
  if (p === "/api/track" && req.method === "POST") return apiResult(await handleTrack(rpc, body()));
  if (p === "/api/claim" && req.method === "POST") return apiResult(await handleClaim(rpc, body()));
  if (p === "/") return new Response(null, { status: 302, headers: { Location: "/app/" } });
  let file = normalize(join(ROOT, decodeURIComponent(p)));
  if (!file.startsWith(ROOT)) return new Response("forbidden", { status: 403 });
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
  if (!existsSync(file) && p.startsWith("/app")) file = join(ROOT, "app/index.html");
  if (!existsSync(file)) return new Response("not found", { status: 404 });
  return new Response(readFileSync(file), { headers: { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" } });
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
    const r = await route(url, req, await readRaw(req));
    const headers: Record<string, string> = {};
    r.headers.forEach((v, k) => (headers[k] = v));
    res.writeHead(r.status, headers);
    res.end(Buffer.from(await r.arrayBuffer()));
  } catch (e) {
    console.error("e2e server error", (e as Error).message);
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end('{"error":"e2e_server"}');
  }
}).listen(PORT, "127.0.0.1", () => console.log(`e2e server ready http://127.0.0.1:${PORT}/app/ db=${PG_CONFIG.database}@${PG_CONFIG.port}`));
