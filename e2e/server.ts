// Local end-to-end server for Shoperks v2 (Update 1 flows + Update 2 flows). LOCAL ONLY: never talks to Supabase,
// Shopify or an email provider.
//
//   /app/*           production SPA build (portal-site/app), SPA fallback
//   /api/admin/*     admin edge function handler (supabase/functions/admin/handler.ts) on Node
//   /api/px|ingest|offers|track|claim|unsubscribe   public api handlers (supabase/functions/api/lib/handlers.ts)
//   /api/webhooks    webhooks edge function handler (HMAC checked with the test secret)
//   /__e2e/token     fresh fake Shopify ID token for the e2e shop (signed with a test secret)
//   /__e2e/state     what the fake Shopify saw (metafield writes, token exchanges, discount calls)
//   /__e2e/rollup    runs fn_metrics_rollup_tick() (the pg_cron job) once
//   /__e2e/grant-discounts   the merchant approved write_discounts (App Bridge scopes.request stub calls this)
//   /__e2e/job/<name>        runs a jobs handler job (fake Admin API, mock email sender)
//   /__e2e/approve           Shoperks staff approves the e2e shop's brand (fn_advertiser_review)
//   /__e2e/flag              sets a feature flag;  /__e2e/reminders-due  makes queued reminders due now
//   /__e2e/seed-targeting    adds the targeting fixture brands;  /__e2e/q/<name>  fixed read-only queries
//   /__e2e/outbox            mock email sender messages and outbox rows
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
import { MockSender } from "../supabase/functions/_shared/email.ts";
import { handleAdmin } from "../supabase/functions/admin/handler.ts";
import {
  handleClaim, handleIngest, handleOffers, handlePx, handleTrack, handleUnsubscribe, type Result,
} from "../supabase/functions/api/lib/handlers.ts";
import { handleJobs, type JobsDeps } from "../supabase/functions/jobs/handler.ts";
import { handleWebhook } from "../supabase/functions/webhooks/handler.ts";
import { FakeAdmin } from "../supabase/tests/lib/fake_admin.ts";
import { FAKE_API_KEY, FAKE_SECRET, idToken, testKey } from "../supabase/tests/lib/fixtures.ts";
import { newPool, PG_CONFIG, pgRpc, resetDb } from "../supabase/tests/lib/pg.ts";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, "../portal-site");
const PORT = Number(process.env.E2E_PORT ?? 4180);
export const E2E_SHOP = "e2e-glow-skin.myshopify.com";
// Update 2: a second host store (Clothing) where buyers see the e2e shop's own offers, and its storefront domain.
export const E2E_HOST2 = "e2e-host-two.myshopify.com";
const GLOW_DOMAIN = "glow-skin.example";
const UNSUB_SECRET = "e2e-unsub-secret";
const JOBS_ENV = { UNSUB_SECRET, PUBLIC_API_BASE: "http://127.0.0.1/api", PORTAL_BASE: "https://portal.e2e.example" };

if (/supabase/.test(PG_CONFIG.host)) throw new Error("refusing to run against Supabase");

await resetDb({ seed: false });
const pool = newPool(10);
// U2 (WP18): versioned buyer consent texts, needed by /claim v2 (inserted at publication in production).
await pool.query(readFileSync(resolve(here, "../docs/v2/compliance/t_legal_doc.sql"), "utf8"));
await pool.query(`do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobname) from cron.job where jobname like 'shoperks_%';
  end if; end $$`);

// Review U2 L9: migration 013 seeds every U2 behaviour flag OFF. The e2e flows run the state after ROLLOUT_U2
// step 11 (affinity, price band, auto-apply links and advertiser learning turned on).
await pool.query(`update t_feature_flag set enabled = true
                   where key in ('targeting_affinity','targeting_price_band','auto_apply_links','advertiser_learning')`);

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

// Update 2 host: Clothing store with read_orders (orders/create webhooks verify its orders) and host terms
// that grant customer contact (reminder emails, Shopify API Terms 6.2.6).
const host2 = await pool.query(
  `insert into t_shop_install (shop_domain, categories, currency, granted_scopes) values ($1, '{fashion_apparel}', 'INR', 'read_orders') returning id`,
  [E2E_HOST2]);
await pool.query(`select public.fn_legal_accept($1, 'host_terms', '2026-12-01', '4242')`, [host2.rows[0].id]);

const rpc = pgRpc(pool);
const db = new BackendDb(rpc);
const shopify = { exchanges: 0, scope: "", probes: 0, metafields: [] as { value: string; namespace: string; key: string; ownerId: string }[] };
const fakeFetch = async (url: string, init?: RequestInit): Promise<Response> => {
  // Storefront discount link probe (made-up code): this Online Store redirects to "/" like Shopify does.
  if (url.startsWith(`https://${GLOW_DOMAIN}/discount/SPPROBE`)) {
    shopify.probes++;
    return new Response(null, { status: 302, headers: { Location: "/" } });
  }
  const body = JSON.parse(String(init?.body ?? "{}"));
  if (url.endsWith("/admin/oauth/access_token")) {
    shopify.exchanges++;
    return Response.json({ access_token: `shpat_e2e_${shopify.exchanges}`, expires_in: 3600,
      refresh_token: `shprt_e2e_${shopify.exchanges}`, refresh_token_expires_in: 7776000, scope: shopify.scope });
  }
  if (url.includes("/graphql.json") && String(body.query).includes("primaryDomain")) {
    return Response.json({ data: { shop: { primaryDomain: { host: GLOW_DOMAIN } } } });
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

// Jobs: the e2e shop's Admin API is the recorded-fixture fake (discounts, bulk code imports, bulk deletes);
// email goes to the in-memory mock sender only.
const admin = new FakeAdmin(E2E_SHOP);
const mail = new MockSender();
const jobsDeps: JobsDeps = {
  db, jobsSecret: "e2e-jobs",
  tokens: async () => ({ getAccessToken: async () => ({ accessToken: admin.token, scopes: "write_discounts,read_orders" }) }) as never,
  fetch: admin.fetch, sleep: admin.sleep, env: JOBS_ENV, email: () => mail,
};

// Fixed read-only queries for the flows (no SQL from the client).
const QUERIES: Record<string, string> = {
  acceptances: `select a.doc, a.version, a.accepted_by, a.revoked_at, d.text_sha256 from t_legal_acceptance a
                  join t_legal_doc d using (doc, version) join t_shop_install s on s.id = a.shop_id
                 where s.shop_domain = $1 order by a.doc`,
  claim: `select status, consent_version, consent_sha256, reminder_consent, verified_at, ref_token, expires_at
            from t_coupon_allocation where order_public_id = $1`,
  redemption: `select status, reverse_reason, refunded_amount from t_redemption where order_id = $1::bigint`,
  attributed: `select status, matched_by, arm, reverse_reason from t_attributed_order where order_id = $1::bigint`,
  serves: `select deal_id::int, arm, (ref_token ~ '^[0-9a-f]{16}$') token_ok from t_offer_serve where order_public_id = $1 order by position`,
  host_order: `select 1 ok from t_host_order where order_public_id = $1`,
};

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
  if (p === "/__e2e/state") {
    return Response.json({ ...shopify, discountCalls: admin.calls.map((c) => c.op), deletes: admin.deletes.length });
  }
  if (p === "/__e2e/rollup") return Response.json({ days: await rpc("fn_metrics_rollup_tick", {}) });
  if (p === "/__e2e/grant-discounts") { shopify.scope = "write_discounts"; return Response.json({ ok: true }); }
  if (p.startsWith("/__e2e/job/")) {
    const r = await handleJobs(new Request(`http://x/functions/v1/jobs/${p.slice(11)}`, { method: "POST", headers: { "x-jobs-secret": "e2e-jobs" } }), jobsDeps);
    return new Response(await r.text(), { status: r.status, headers: { "Content-Type": "application/json" } });
  }
  if (p === "/__e2e/approve") {
    const b = await pool.query("select b.id from t_partner_brand b join t_shop_install s on s.id = b.shop_id where s.shop_domain = $1", [E2E_SHOP]);
    return Response.json(await rpc("fn_advertiser_review", { p_brand_id: b.rows[0].id, p_approve: true }));
  }
  if (p === "/__e2e/flag") {
    await pool.query("update t_feature_flag set enabled = $2 where key = $1", [url.searchParams.get("key"), url.searchParams.get("on") === "1"]);
    return Response.json({ ok: true });
  }
  if (p === "/__e2e/reminders-due") {
    const r = await pool.query("update t_email_outbox set due_at = now() - interval '1 minute' where status = 'queued' returning id");
    return Response.json({ due: r.rowCount });
  }
  if (p === "/__e2e/outbox") {
    const rows = (await pool.query("select status, skip_reason from t_email_outbox order by id")).rows;
    return Response.json({ sent: mail.sent.map((m) => ({ to: m.to, subject: m.subject, text: m.text, headers: m.headers })), rows });
  }
  if (p === "/__e2e/seed-targeting") {
    // Halo Hair: haircare (affinity skincare -> haircare 3). Pricey Perfume: fragrance (2) with a 20,000 minimum spend.
    for (const [name, cat, min] of [["Halo Hair", "haircare", 0], ["Pricey Perfume", "fragrance", 20000]] as const) {
      const slug = name.toLowerCase().replace(/[^a-z]+/g, "-");
      const b = await pool.query(`insert into t_partner_brand (store_type, store_identifier, name, website, categories, review_status)
        values ('shopify', $1, $2, $3, $4, 'approved') returning id`, [`${slug}.myshopify.com`, name, `https://${slug}.example`, [cat]]);
      await pool.query(`insert into t_partner_deal (brand_id, code, title, valid_till, max_allocations, currency, code_mode, redeem_min_subtotal)
        values ($1, $2, $3, now() + interval '60 days', 1000, 'INR', 'shared', $4)`, [b.rows[0].id, `T${slug.slice(0, 6).toUpperCase()}`, `${name} offer`, min]);
    }
    return Response.json({ ok: true });
  }
  if (p.startsWith("/__e2e/q/")) {
    const sql = QUERIES[p.slice(9)];
    if (!sql) return new Response("unknown query", { status: 404 });
    return Response.json((await pool.query(sql, [url.searchParams.get("a")])).rows);
  }
  if (p === "/api/webhooks" && req.method === "POST") {
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
    return handleWebhook(new Request(url, { method: "POST", headers, body: raw }), { db, secret: FAKE_SECRET });
  }
  if (p === "/api/unsubscribe" && req.method === "POST") {
    const r = await handleUnsubscribe(rpc, url.searchParams.get("t"), {}, UNSUB_SECRET);
    return new Response(r.text ?? "", { status: r.status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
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
