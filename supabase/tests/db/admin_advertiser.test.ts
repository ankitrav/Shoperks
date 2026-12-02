// WP8 (Update 2): advertiser role, brand, offers, versioning, terms and learning consent, host terms, guidance.
// Real local DB (v1 schema + every migration incl. 014), fake ID tokens, fake Shopify. Legal texts come from the
// generated docs/v2/compliance/t_legal_doc.sql (the same inserts WP24 runs after publication).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { BackendDb } from "../../functions/_shared/db.ts";
import { TokenService } from "../../functions/_shared/tokens.ts";
import { type AdminDeps, handleAdmin } from "../../functions/admin/handler.ts";
import { FAKE_API_KEY, FAKE_SECRET, FakeShopify, idToken, SHOP, testKey } from "../lib/fixtures.ts";
import { newPool, pgRpc, q, resetDb, SUPABASE_DIR } from "../lib/pg.ts";

const OTHER = "other-shop.myshopify.com";
const V = "2026-12-01";
const LEGAL_SQL = join(SUPABASE_DIR, "..", "docs/v2/compliance/t_legal_doc.sql");

let pool: pg.Pool;
let deps: AdminDeps;
let fake: FakeShopify;
let shopId: number;
let primaryHost = "shop.pahadi-threads.in";
let probeAuto = false;                 // U2 integration: discount link probe answer of the fake storefront
const probes: string[] = [];

before(async () => {
  await resetDb({ seed: false });
  pool = newPool(10);
  const db = new BackendDb(pgRpc(pool));
  fake = new FakeShopify();
  const fetch = async (url: string, init?: RequestInit) => {
    if (url.includes("/discount/SPPROBE")) {   // storefront probe (made-up code), never Shopify's Admin API
      probes.push(url);
      return probeAuto ? new Response(null, { status: 302, headers: { Location: "/" } }) : new Response("nope", { status: 404 });
    }
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (url.includes("/graphql.json") && String(body.query).includes("primaryDomain")) {
      fake.calls.graphql++;
      return Response.json({ data: { shop: { primaryDomain: { host: primaryHost } } } });
    }
    if (url.includes("/graphql.json") && String(body.query).includes("metafieldsSet")) {
      return Response.json({ data: { metafieldsSet: { metafields: [], userErrors: [] } } });
    }
    return fake.fetch(url, init);
  };
  const svc = new TokenService({ db, key: await testKey(), clientId: FAKE_API_KEY, clientSecret: FAKE_SECRET, fetch });
  deps = { db, tokens: async () => svc, apiKey: FAKE_API_KEY, apiSecret: FAKE_SECRET, fetch };
  assert.equal((await call("GET", "/bootstrap")).status, 200);
  shopId = Number((await q<{ id: string }>(pool, "select id from t_shop_install where shop_domain = $1", [SHOP]))[0].id);
  // A brand of another store whose name a new brand must not take.
  await pool.query(`insert into t_partner_brand (store_type, store_identifier, name, website, categories, review_status)
                    values ('shopify', 'alpha.myshopify.com', 'Alpha', 'https://alpha.example', '{beauty_skincare}', 'approved')`);
});
after(async () => { await pool?.end(); });

async function call(method: string, path: string, body?: unknown, tokenOver: Record<string, unknown> = {}) {
  const r = await handleAdmin(new Request(`http://x/functions/v1/admin${path}`, {
    method,
    headers: { Authorization: `Bearer ${await idToken(tokenOver)}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), deps);
  const t = await r.text();
  return { status: r.status, body: t ? JSON.parse(t) : null };
}
const other = { iss: `https://${OTHER}/admin`, dest: `https://${OTHER}`, sub: "77" };
const acceptances = (doc?: string) => q<{ doc: string; version: string; accepted_by: string; accepted_at: Date; revoked_at: Date | null; revoked_by: string | null }>(
  pool, `select * from t_legal_acceptance where shop_id = $1 ${doc ? "and doc = $2" : ""} order by id`, doc ? [shopId, doc] : [shopId]);
const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();
const OFFER = { title: "15% off at Pahadi Threads", discountType: "percentage", discountValue: 15, endsAt: inDays(30), maxClaims: 200 };

test("before the texts are published: /legal/current is empty and enabling is refused (unknown_version)", async () => {
  assert.deepEqual((await call("GET", "/legal/current")).body, []);
  const r = await call("POST", "/advertiser/enable", { acceptTerms: { version: V }, learningConsent: null });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "unknown_version");
  assert.equal((await acceptances()).length, 0);
});

test("brand cannot be saved before Publish offers is on", async () => {
  const r = await call("PUT", "/advertiser/brand", { name: "Pahadi Threads", website: "https://pahadi.example", categories: ["fashion_apparel"] });
  assert.equal(r.status, 403);
  assert.equal(r.body.error, "advertiser_not_enabled");
  assert.equal((await call("GET", "/advertiser/brand")).status, 404);
});

test("published texts: /legal/current lists the 3 merchant documents with url, hash, accepted=false", async () => {
  await pool.query(readFileSync(LEGAL_SQL, "utf8"));
  await pool.query(readFileSync(LEGAL_SQL, "utf8")); // re-run is a no-op
  const lock = JSON.parse(readFileSync(join(SUPABASE_DIR, "..", "docs/v2/compliance/legal-docs.lock.json"), "utf8"));
  const r = await call("GET", "/legal/current");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.map((d: { doc: string }) => d.doc), ["advertiser_learning_consent", "advertiser_terms", "host_terms"]);
  for (const d of r.body) {
    const l = lock.docs.find((x: { doc: string }) => x.doc === d.doc);
    assert.equal(d.version, V);
    assert.equal(d.sha256, l.sha256);
    assert.equal(d.url, l.url);
    assert.equal(d.accepted, false);
  }
});

test("POST /advertiser/enable: terms are mandatory (400 terms_required), bad versions write nothing", async () => {
  for (const body of [{}, { learningConsent: { version: V } }, { acceptTerms: {} }, { acceptTerms: { version: 1 } }]) {
    const r = await call("POST", "/advertiser/enable", body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(r.body.error, "terms_required");
  }
  for (const body of [{ acceptTerms: { version: "2020-01-01" } }, { acceptTerms: { version: V }, learningConsent: { version: "2099-01-01" } },
                      { acceptTerms: { version: "v1" } }]) {
    const r = await call("POST", "/advertiser/enable", body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(r.body.error, "unknown_version");
  }
  assert.equal((await acceptances()).length, 0, "no partial acceptance when the learning version is unknown");
  assert.equal((await call("GET", "/bootstrap")).body.roles.advertiser, false);
});

test("POST /advertiser/enable without a staff user id in the token: 403 user_required", async () => {
  const r = await call("POST", "/advertiser/enable", { acceptTerms: { version: V } }, { sub: undefined });
  assert.equal(r.status, 403);
  assert.equal(r.body.error, "user_required");
  const r2 = await call("POST", "/advertiser/enable", { acceptTerms: { version: V } }, { sub: "not-a-number" });
  assert.equal(r2.status, 403);
});

test("POST /advertiser/enable: terms only; acceptance row has version, user id, time; asks for write_discounts", async () => {
  const before = Date.now();
  const r = await call("POST", "/advertiser/enable", { acceptTerms: { version: V }, learningConsent: null });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, needsScopes: ["write_discounts"] });
  const rows = await acceptances();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].doc, "advertiser_terms");
  assert.equal(rows[0].version, V);
  assert.equal(rows[0].accepted_by, "42");
  assert.ok(rows[0].accepted_at.getTime() >= before - 1000);
  assert.equal(rows[0].revoked_at, null);
  const s = (await q<{ is_advertiser: boolean; advertiser_enabled_at: Date; primary_domain: string }>(pool,
    "select is_advertiser, advertiser_enabled_at, primary_domain from t_shop_install where id = $1", [shopId]))[0];
  assert.equal(s.is_advertiser, true);
  assert.ok(s.advertiser_enabled_at);
  assert.equal(s.primary_domain, primaryHost);
  const boot = (await call("GET", "/bootstrap")).body;
  assert.equal(boot.roles.advertiser, true);
  const st = (await call("GET", "/advertiser/state")).body;
  assert.equal(st.enabled, true);
  assert.equal(st.terms.active, true);
  assert.equal(st.learning.active, false);
  assert.deepEqual(st.scopes.missing, ["write_discounts"]);
  assert.equal(st.brand, null);
  assert.equal(st.grantedScopes, undefined, "raw scope string not exposed");
});

test("enabling again keeps the first acceptance and enabled time; adding learning consent records it", async () => {
  const first = (await acceptances("advertiser_terms"))[0];
  const at = (await q<{ t: Date }>(pool, "select advertiser_enabled_at t from t_shop_install where id = $1", [shopId]))[0].t;
  const r = await call("POST", "/advertiser/enable", { acceptTerms: { version: V }, learningConsent: { version: V } }, { sub: "43" });
  assert.equal(r.status, 200);
  const terms = await acceptances("advertiser_terms");
  assert.equal(terms.length, 1);
  assert.equal(terms[0].accepted_by, first.accepted_by);
  assert.equal(terms[0].accepted_at.getTime(), first.accepted_at.getTime());
  const learning = await acceptances("advertiser_learning_consent");
  assert.equal(learning.length, 1);
  assert.equal(learning[0].accepted_by, "43");
  assert.equal(learning[0].version, V);
  assert.equal((await q<{ t: Date }>(pool, "select advertiser_enabled_at t from t_shop_install where id = $1", [shopId]))[0].t.getTime(), at.getTime());
  assert.equal((await q<{ a: boolean }>(pool, "select fn_legal_active($1, 'advertiser_learning_consent') a", [shopId]))[0].a, true);
  assert.equal((await q<{ a: boolean }>(pool, "select fn_legal_active($1, 'advertiser_learning_consent', 'advertiser_learning') a", [shopId]))[0].a, true);
});

test("PUT /advertiser/consent {learning:false}: revoked_at set, inactive at once; GET shows it; turning on again re-accepts", async () => {
  const off = await call("PUT", "/advertiser/consent", { learning: false }, { sub: "44" });
  assert.equal(off.status, 200);
  assert.equal(off.body.learning.active, false);
  assert.equal(off.body.terms.active, true);
  const row = (await acceptances("advertiser_learning_consent"))[0];
  assert.ok(row.revoked_at);
  assert.equal(row.revoked_by, "44");
  // What the next /offers reads (fn_host_context_u2 'learningConsent', draft 019): fn_legal_active.
  assert.equal((await q<{ a: boolean }>(pool, "select fn_legal_active($1, 'advertiser_learning_consent') a", [shopId]))[0].a, false);
  assert.equal((await call("GET", "/advertiser/consent")).body.learning.active, false);

  assert.equal((await call("PUT", "/advertiser/consent", { learning: true })).status, 400, "version required");
  assert.equal((await call("PUT", "/advertiser/consent", { learning: true, version: "2031-01-01" })).body.error, "unknown_version");
  assert.equal((await call("PUT", "/advertiser/consent", { learning: "yes" })).status, 400);
  const on = await call("PUT", "/advertiser/consent", { learning: true, version: V }, { sub: "45" });
  assert.equal(on.status, 200);
  assert.equal(on.body.learning.active, true);
  assert.equal(on.body.learning.version, V);
  const again = (await acceptances("advertiser_learning_consent"))[0];
  assert.equal(again.revoked_at, null);
  assert.equal(again.accepted_by, "45", "a new acceptance after a revoke records the new user and time");
  assert.ok(again.accepted_at.getTime() > row.accepted_at.getTime());
});

test("consent cannot be given by a shop without advertiser terms (403 advertiser_not_enabled)", async () => {
  await call("GET", "/bootstrap", undefined, other);
  const r = await call("PUT", "/advertiser/consent", { learning: true, version: V }, other);
  assert.equal(r.status, 403);
  assert.equal(r.body.error, "advertiser_not_enabled");
});

test("lapsed version (accepted_until in the past): no longer active and no longer accepted", async () => {
  await pool.query(`insert into t_legal_doc (doc, version, text_sha256, url, accepted_until)
                    values ('advertiser_learning_consent', '2026-01-01', repeat('a', 64), 'https://example.com/old', now() - interval '1 day')`);
  const r = await call("PUT", "/advertiser/consent", { learning: true, version: "2026-01-01" });
  assert.equal(r.body.error, "unknown_version");
  assert.equal((await call("GET", "/advertiser/consent")).body.learning.version, V);
});

test("POST /host/terms: stores the acceptance with user id; /legal/current shows accepted; bad versions refused", async () => {
  assert.equal((await call("POST", "/host/terms", { version: "2030-01-01" })).body.error, "unknown_version");
  assert.equal((await call("POST", "/host/terms", { version: "x" })).status, 400);
  assert.equal((await call("POST", "/host/terms", {}, { sub: undefined })).status, 403);
  const r = await call("POST", "/host/terms", { version: V });
  assert.equal(r.status, 200);
  assert.equal(r.body.doc, "host_terms");
  assert.equal(r.body.version, V);
  assert.ok(r.body.acceptedAt);
  const row = (await acceptances("host_terms"))[0];
  assert.equal(row.accepted_by, "42");
  const cur = (await call("GET", "/legal/current")).body as { doc: string; accepted: boolean }[];
  assert.equal(cur.find((d) => d.doc === "host_terms")!.accepted, true);
  assert.equal((await q<{ a: boolean }>(pool, "select fn_legal_active($1, 'host_terms', 'customer_contact') a", [shopId]))[0].a, true);
  // The other shop has accepted nothing.
  const o = (await call("GET", "/legal/current", undefined, other)).body as { accepted: boolean }[];
  assert.ok(o.every((d) => !d.accepted));
});

test("scope request flow: after the merchant grants write_discounts, /advertiser/scopes/refresh reports nothing missing", async () => {
  assert.deepEqual((await call("POST", "/advertiser/scopes/refresh")).body.missing, ["write_discounts"]);
  fake.scope = "write_discounts";
  const r = await call("POST", "/advertiser/scopes/refresh");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { granted: ["write_discounts"], missing: [] });
  assert.deepEqual((await call("GET", "/advertiser/state")).body.scopes.missing, []);
  assert.deepEqual((await call("POST", "/advertiser/enable", { acceptTerms: { version: V } })).body, { ok: true });
});

test("PUT /advertiser/brand: validation, first save is pending, name collision 409, update in place", async () => {
  assert.equal((await call("PUT", "/advertiser/brand", { name: "Pahadi Threads" })).body.error, "brand_incomplete");
  const bad: [Record<string, unknown>, string][] = [
    [{ name: "P", website: "https://p.example", categories: ["pets"] }, "invalid_name"],
    [{ name: "Pahadi", website: "http://p.example", categories: ["pets"] }, "invalid_website"],
    [{ name: "Pahadi", website: "https://p.example", categories: [] }, "invalid_categories"],
    [{ name: "Pahadi", website: "https://p.example", categories: ["a", "b", "c", "d"].map((x) => "pets" + x) }, "invalid_categories"],
    [{ name: "Pahadi", website: "https://p.example", categories: ["pets"], supportEmail: "nope" }, "invalid_support_email"],
    [{ name: "Pahadi", website: "https://p.example", categories: ["pets"], logo: "javascript:alert(1)" }, "invalid_logo"],
    [{ name: "Pahadi", website: "https://p.example", categories: ["pets"], shopId: 9 }, "invalid_field"],
  ];
  for (const [b, code] of bad) {
    const r = await call("PUT", "/advertiser/brand", b);
    assert.equal(r.status, 400, code);
    assert.equal(r.body.error, code);
  }
  // Valid pattern but not in the taxonomy: refused by the DB check.
  assert.equal((await call("PUT", "/advertiser/brand", { name: "Pahadi", website: "https://p.example", categories: ["made_up"] })).body.error, "invalid_categories");
  assert.equal((await call("PUT", "/advertiser/brand", { name: "Alpha", website: `https://${primaryHost}`, categories: ["pets"] })).status, 409);
  // Review U2 H1: the website must be the shop's own store (primary domain or myshopify), never another site.
  for (const w of ["https://p.example", "https://shop.pahadi-threads.in.evil.example", `https://${primaryHost}:8443/x`, "https://evil.example/?u=shop.pahadi-threads.in"]) {
    const x = await call("PUT", "/advertiser/brand", { name: "Pahadi", website: w, categories: ["pets"] });
    assert.equal(x.status, 400, w);
    assert.equal(x.body.error, "website_not_own_domain", w);
  }

  const r = await call("PUT", "/advertiser/brand", {
    name: "Pahadi Threads", tagline: "Handwoven in the hills", website: `https://${primaryHost}/collections/all`, categories: ["fashion_apparel"],
    supportEmail: "help@pahadi.example",
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.reviewStatus, "pending");
  assert.equal(r.body.name, "Pahadi Threads");
  assert.deepEqual(r.body.categories, ["fashion_apparel"]);
  // U2 integration: the first save probes the link route at once (404 here -> copy) instead of waiting a day.
  assert.equal(r.body.discountLink.mode, "copy");
  assert.equal(r.body.discountLink.host, primaryHost);
  assert.ok(r.body.discountLink.checkedAt, "probed on first save");
  assert.deepEqual(probes, [`https://${primaryHost}/discount/SPPROBE?redirect=%2F`]);
  const row = (await q<{ shop_id: string; store_identifier: string }>(pool, "select shop_id, store_identifier from t_partner_brand where name = 'Pahadi Threads'"))[0];
  assert.equal(Number(row.shop_id), shopId);
  assert.equal(row.store_identifier, SHOP);

  const u = await call("PUT", "/advertiser/brand", { tagline: "New line", discountLinkForceCopy: true });
  assert.equal(u.body.tagline, "New line", "not approved yet: changes apply at once (Shoperks reviews them with the first offer)");
  assert.equal(u.body.pendingReview, null);
  assert.equal(u.body.name, "Pahadi Threads");
  // The myshopify address of the shop is accepted too.
  assert.equal((await call("PUT", "/advertiser/brand", { website: `https://${SHOP}` })).body.website, `https://${SHOP}`);
  assert.equal((await call("PUT", "/advertiser/brand", { website: `https://www.${primaryHost}` })).body.website, `https://www.${primaryHost}`);
  assert.equal(u.body.discountLinkForceCopy, true);
  assert.equal(u.body.discountLink.mode, "copy");
  assert.equal((await q(pool, "select 1 from t_partner_brand where shop_id = $1", [shopId])).length, 1);
  assert.equal((await call("GET", "/advertiser/brand")).body.tagline, "New line");
});

test("auto link mode shows unless the advertiser forces copy; a new primary domain resets the probe", async () => {
  await pool.query("update t_partner_brand set discount_link_mode = 'auto', discount_link_checked_at = now() where shop_id = $1", [shopId]);
  assert.equal((await call("GET", "/advertiser/brand")).body.discountLink.mode, "copy", "forced copy wins");
  assert.equal((await call("PUT", "/advertiser/brand", { discountLinkForceCopy: false })).body.discountLink.mode, "auto");
  primaryHost = "pahadi-threads.com";
  await call("POST", "/advertiser/enable", { acceptTerms: { version: V } });
  const b = (await call("GET", "/advertiser/brand")).body;
  assert.deepEqual(b.discountLink, { mode: "copy", host: "pahadi-threads.com", checkedAt: null });
});

test("POST /advertiser/brand/link-check re-runs the probe now: a storefront that redirects becomes auto", async () => {
  probeAuto = true;
  const n = probes.length;
  const r = await call("POST", "/advertiser/brand/link-check");
  assert.equal(r.status, 200);
  assert.equal(r.body.mode, "auto");
  assert.equal(r.body.host, "pahadi-threads.com");
  assert.ok(r.body.checkedAt);
  assert.equal(probes.length, n + 1);
  probeAuto = false;
  assert.equal((await call("POST", "/advertiser/brand/link-check", undefined, other)).status, 404, "no brand yet");
});

test("a v1 brand row for the same store is taken over, not duplicated", async () => {
  await call("GET", "/bootstrap", undefined, other);
  await pool.query(`insert into t_partner_brand (store_type, store_identifier, name, website, categories)
                    values ('shopify', $1, 'Old Other', 'https://old.example', '{pets}')`, [OTHER]);
  // Enable for the other shop needs its own terms.
  assert.equal((await call("POST", "/advertiser/enable", { acceptTerms: { version: V } }, other)).status, 200);
  const r = await call("PUT", "/advertiser/brand", { tagline: "Back again" }, other);
  assert.equal(r.status, 200);
  assert.equal(r.body.name, "Old Other");
  // The v1 row was already approved: the new line waits for review (review U2 H1), the live line stays.
  assert.equal(r.body.tagline, "");
  assert.deepEqual(r.body.pendingReview.fields, { tagline: "Back again" });
  assert.equal((await q(pool, "select 1 from t_partner_brand where store_identifier = $1", [OTHER])).length, 1);
});

test("GET /advertiser/guidance: label and generic text; empty before draft 019; only sourced rows for the brand's categories", async () => {
  let r = await call("GET", "/advertiser/guidance");
  assert.equal(r.status, 200);
  assert.equal(r.body.label, "Guidance from public sources, not from Shoperks or store data");
  assert.match(r.body.genericText, /Most first-order offers/);
  assert.deepEqual(r.body.rows, []);
  assert.equal((await call("GET", "/advertiser/guidance?category=NOPE;drop")).status, 400);
  // Same definition as draft 019 (owned by WP17).
  await pool.query(`create table if not exists public.t_discount_guidance (
    id bigint generated always as identity primary key, category text references public.t_category(code),
    unit text not null check (unit in ('percent','amount_inr')), typical_min numeric(10,2) not null check (typical_min >= 0),
    typical_max numeric(10,2) not null, source_name text not null check (length(source_name) between 3 and 200),
    source_url text not null check (source_url ~ '^https://'), as_of date not null, note text not null default '',
    check (typical_max >= typical_min))`);
  await pool.query(`insert into t_discount_guidance (category, unit, typical_min, typical_max, source_name, source_url, as_of) values
    ('fashion_apparel', 'percent', 10, 20, 'Public report A', 'https://example.com/a', '2026-10-01'),
    (null, 'percent', 5, 15, 'Public report B', 'https://example.com/b', '2026-09-01'),
    ('pets', 'percent', 8, 12, 'Public report C', 'https://example.com/c', '2026-08-01')`);
  r = await call("GET", "/advertiser/guidance");
  assert.deepEqual(r.body.rows.map((x: { sourceName: string }) => x.sourceName), ["Public report A", "Public report B"]);
  assert.deepEqual(r.body.rows[0], { category: "fashion_apparel", unit: "percent", typicalMin: 10, typicalMax: 20,
    sourceName: "Public report A", sourceUrl: "https://example.com/a", asOf: "2026-10-01", note: "" });
  r = await call("GET", "/advertiser/guidance?category=pets");
  assert.deepEqual(r.body.rows.map((x: { sourceName: string }) => x.sourceName), ["Public report C", "Public report B"], "category rows first, then rows for all categories");
  await pool.query("drop table t_discount_guidance");
});

let first: string;
test("POST /advertiser/offers: validation; first offer is pending_review with defaults (21 days, lift test on) and is not served", async () => {
  const bad: [Record<string, unknown>, string][] = [
    [{ ...OFFER, startsAt: inDays(1) }, "invalid_field"],
    [{ ...OFFER, validTill: inDays(40) }, "invalid_field"],
    [{ ...OFFER, validityDays: 13 }, "invalid_validity_days"],
    [{ ...OFFER, validityDays: 31 }, "invalid_validity_days"],
    [{ ...OFFER, discountValue: 95 }, "invalid_discount_value"],
    [{ ...OFFER, discountValue: 0 }, "invalid_discount_value"],
    [{ ...OFFER, discountType: "free_shipping" }, "invalid_discount_type"],
    [{ ...OFFER, endsAt: inDays(0.5) }, "invalid_ends_at"],
    [{ ...OFFER, endsAt: inDays(400) }, "invalid_ends_at"],
    [{ ...OFFER, title: "ab" }, "invalid_title"],
    [{ ...OFFER, title: "x".repeat(41) }, "invalid_title"],
    [{ ...OFFER, maxClaims: 0 }, "invalid_max_claims"],
    [{ ...OFFER, codePrefix: "TOOLONGX" }, "invalid_code_prefix"],
    [{ ...OFFER, combinesWith: { orderDiscounts: true } }, "invalid_combines_with"],
    [{ ...OFFER, liftTest: "yes" }, "invalid_lift_test"],
    [{ discountType: "percentage", discountValue: 10, endsAt: inDays(30) }, "missing_title"],
  ];
  for (const [b, code] of bad) {
    const r = await call("POST", "/advertiser/offers", b);
    assert.equal(r.status, 400, code);
    assert.equal(r.body.error, code);
  }
  const r = await call("POST", "/advertiser/offers", { ...OFFER, codePrefix: "pahadi", redeemMinSubtotal: 999 });
  assert.equal(r.status, 201);
  const o = r.body;
  first = o.id;
  assert.equal(o.status, "pending_review");
  assert.equal(o.version, 1);
  assert.equal(o.validityDays, 21);
  assert.equal(o.liftTest, true);
  assert.equal(o.currency, "INR");
  assert.equal(o.codePrefix, "PAHADI");
  assert.equal(Number(o.redeemMinSubtotal), 999);
  assert.equal(o.maxClaims, 200);
  assert.deepEqual(o.pool, { available: 0, assigned: 0, redeemed: 0 });
  assert.equal(o.cohort, null);
  const d = (await q<{ code_mode: string; code: string | null; valid_till: Date; end_time: Date; lift_control_bp: number }>(pool,
    "select code_mode, code, valid_till, end_time, lift_control_bp from t_partner_deal where id = $1", [first]))[0];
  assert.equal(d.code_mode, "unique");
  assert.equal(d.code, null);
  assert.equal(d.lift_control_bp, 500);
  assert.equal(Math.round((d.valid_till.getTime() - d.end_time.getTime()) / 86_400_000), 28, "latest code expiry = end + 21 + 7 days");
  // Not served: the selector candidates (fn_host_context) only take live deals.
  const ctx = (await q<{ c: { candidates: { dealId: number }[] } }>(pool, "select fn_host_context($1) c", [shopId]))[0].c;
  assert.ok(!ctx.candidates.some((c) => String(c.dealId) === first));
  // Lift test can be unticked.
  const off = await call("POST", "/advertiser/offers", { ...OFFER, title: "Second try", liftTest: false, validityDays: 30 });
  assert.equal(off.body.liftTest, false);
  assert.equal(off.body.validityDays, 30);
  assert.equal(off.body.status, "pending_review");
  await call("POST", `/advertiser/offers/${off.body.id}/end`);
});

test("Shoperks approval in SQL (fn_advertiser_review): pending offers go live, later offers start live and are served", async () => {
  const brandId = (await q<{ id: string }>(pool, "select id from t_partner_brand where shop_id = $1", [shopId]))[0].id;
  const r = (await q<{ r: { offers: number } }>(pool, "select fn_advertiser_review($1, true) r", [brandId]))[0].r;
  assert.equal(r.offers, 1, "the ended offer stays ended");
  const list = (await call("GET", "/advertiser/offers")).body as { id: string; status: string }[];
  assert.equal(list.find((o) => o.id === first)!.status, "live");
  // Re-review R1: a later offer with new wording waits for Shoperks (fn_review_offer); approved wording goes live.
  const second = await call("POST", "/advertiser/offers", { ...OFFER, title: "Ten off", discountValue: 10 });
  assert.equal(second.body.status, "pending_review");
  assert.equal((await q<{ r: { ok: boolean } }>(pool, "select fn_review_offer($1, true) r", [second.body.id]))[0].r.ok, true);
  assert.equal(((await call("GET", "/advertiser/offers")).body as { id: string; status: string }[]).find((o) => o.id === second.body.id)!.status, "live");
  const same = await call("POST", "/advertiser/offers", { ...OFFER, title: "Ten off", discountValue: 12 });
  assert.equal(same.body.status, "live", "wording Shoperks already approved for this brand goes live at once");
  await call("POST", `/advertiser/offers/${same.body.id}/end`);
  const ctx = (await q<{ c: { candidates: { dealId: number }[] } }>(pool, "select fn_host_context($1) c", [shopId]))[0].c;
  assert.ok(ctx.candidates.some((c) => String(c.dealId) === first));
  await call("POST", `/advertiser/offers/${second.body.id}/end`);
});

test("PATCH in place: title, end date, coupons, validity, lift test keep the same offer id and version", async () => {
  const r = await call("PATCH", `/advertiser/offers/${first}`, { title: "15% off everything", maxClaims: 300, validityDays: 28, liftTest: false, endsAt: inDays(60) });
  assert.equal(r.status, 200);
  assert.equal(r.body.id, first);
  assert.equal(r.body.version, 1);
  // Review U2 H1: the brand is approved and the offer live, so the new title waits for review; the rest applies now.
  assert.equal(r.body.title, "15% off at Pahadi Threads");
  assert.deepEqual(r.body.pendingReview.fields, { title: "15% off everything" });
  const rev = (await q<{ id: string }>(pool, "select id from t_brand_revision where deal_id = $1 and status = 'pending'", [first]))[0].id;
  assert.deepEqual((await q<{ r: unknown }>(pool, "select fn_review_revision($1, true) r", [rev]))[0].r, { revisionId: String(rev), approved: true });
  const after = ((await call("GET", "/advertiser/offers")).body as { id: string; title: string; pendingReview: unknown }[]).find((o) => o.id === first)!;
  assert.equal(after.title, "15% off everything");
  assert.equal(after.pendingReview, null);
  assert.equal(r.body.maxClaims, 300);
  assert.equal(r.body.validityDays, 28);
  assert.equal(r.body.liftTest, false);
  assert.equal((await call("PATCH", `/advertiser/offers/${first}`, {})).body.error, "invalid_body");
  assert.equal((await call("PATCH", `/advertiser/offers/${first}`, { discountValue: 120 })).body.error, "invalid_discount_value", "percent range checked against the stored type");
  await pool.query("update t_partner_deal set allocated_count = 5 where id = $1", [first]);
  assert.equal((await call("PATCH", `/advertiser/offers/${first}`, { maxClaims: 4 })).body.error, "max_claims_below_claimed");
});

let v2: string;
test("PATCH discount value: version 2 replaces version 1; codes already given out keep working; old id refused", async () => {
  const brand = (await q<{ id: string }>(pool, "select id from t_partner_brand where shop_id = $1", [shopId]))[0].id;
  await pool.query(`insert into t_issued_code (deal_id, advertiser_shop_id, code, status, assigned_at) values ($1, $2, 'PAHADI-SPOLD00001', 'assigned', now())`, [first, shopId]);
  const r = await call("PATCH", `/advertiser/offers/${first}`, { discountValue: 20, title: "20% off everything" });
  assert.equal(r.status, 200);
  v2 = r.body.id;
  assert.notEqual(v2, first);
  assert.equal(r.body.version, 2);
  assert.equal(Number(r.body.discountValue), 20);
  assert.equal(r.body.status, "live", "same status as the replaced version");
  assert.equal(r.body.replacesId, first);
  assert.equal(r.body.validityDays, 28, "other fields carried over");
  assert.equal(r.body.claimed, 0);
  // The approved title stays on the new version; the title change waits for review on the new row.
  assert.equal(r.body.title, "15% off everything");
  assert.deepEqual(r.body.pendingReview.fields, { title: "20% off everything" });
  const old = (await q<{ status: string; replaced_by_deal_id: string; discount_value: string; brand_id: string }>(pool,
    "select status, replaced_by_deal_id, discount_value, brand_id from t_partner_deal where id = $1", [first]))[0];
  assert.equal(old.status, "ended");
  assert.equal(old.replaced_by_deal_id, v2);
  assert.equal(Number(old.discount_value), 15);
  assert.equal(old.brand_id, brand);
  assert.equal((await q<{ status: string }>(pool, "select status from t_issued_code where code = 'PAHADI-SPOLD00001'"))[0].status, "assigned");
  const list = (await call("GET", "/advertiser/offers")).body as { id: string }[];
  assert.ok(list.some((o) => o.id === v2));
  assert.ok(!list.some((o) => o.id === first), "replaced versions are not listed");
  const again = await call("PATCH", `/advertiser/offers/${first}`, { title: "stale tab" });
  assert.equal(again.status, 409);
  assert.deepEqual(again.body, { error: "offer_replaced", replacedById: v2 });
  // Same values again: no new version.
  assert.equal((await call("PATCH", `/advertiser/offers/${v2}`, { discountValue: 20, discountType: "percentage" })).body.id, v2);
  // Minimum spend is versioned too.
  const r3 = await call("PATCH", `/advertiser/offers/${v2}`, { redeemMinSubtotal: 1500 });
  assert.equal(r3.body.version, 3);
  v2 = r3.body.id;
});

test("pause, resume, end: transitions, idempotent repeats, invalid moves 409", async () => {
  let r = await call("POST", `/advertiser/offers/${v2}/pause`);
  assert.equal(r.body.status, "paused");
  assert.equal((await call("POST", `/advertiser/offers/${v2}/pause`)).body.status, "paused");
  const ctx = (await q<{ c: { candidates: { dealId: number }[] } }>(pool, "select fn_host_context($1) c", [shopId]))[0].c;
  assert.ok(!ctx.candidates.some((c) => String(c.dealId) === v2), "paused offers are not served");
  r = await call("POST", `/advertiser/offers/${v2}/resume`);
  assert.equal(r.body.status, "live");
  r = await call("POST", `/advertiser/offers/${v2}/end`);
  assert.equal(r.body.status, "ended");
  assert.equal((await call("POST", `/advertiser/offers/${v2}/end`)).body.status, "ended");
  const bad = await call("POST", `/advertiser/offers/${v2}/resume`);
  assert.equal(bad.status, 409);
  assert.equal(bad.body.error, "invalid_transition");
  assert.equal((await call("PATCH", `/advertiser/offers/${v2}`, { title: "Back" })).body.error, "offer_ended");
  assert.equal((await call("POST", "/advertiser/offers/abc/pause")).status, 404);
  assert.equal((await call("POST", "/advertiser/offers/999999/pause")).status, 404);
});

test("a shop can never see or change another shop's offers", async () => {
  const mine = await call("POST", "/advertiser/offers", { ...OFFER, title: "Mine only" });
  assert.equal(mine.status, 201);
  assert.equal(mine.body.status, "pending_review");
  // Re-review R1: pause and resume cannot skip the copy review; end and republish with new words waits too.
  assert.equal((await call("POST", `/advertiser/offers/${mine.body.id}/pause`)).body.status, "paused");
  assert.equal((await call("POST", `/advertiser/offers/${mine.body.id}/resume`)).body.status, "pending_review");
  await q(pool, "select fn_review_offer($1, true)", [mine.body.id]);
  for (const [m, p, b] of [["PATCH", `/advertiser/offers/${mine.body.id}`, { title: "Hijack" }],
                           ["POST", `/advertiser/offers/${mine.body.id}/pause`, undefined],
                           ["POST", `/advertiser/offers/${mine.body.id}/end`, undefined]] as const) {
    const r = await call(m, p, b, other);
    assert.ok([404, 409].includes(r.status), `${m} ${p}: ${r.status}`);
    assert.notEqual(r.body.error, undefined);
  }
  assert.equal((await q<{ status: string; title: string }>(pool, "select status, title from t_partner_deal where id = $1", [mine.body.id]))[0].status, "live");
  assert.ok(!((await call("GET", "/advertiser/offers", undefined, other)).body as { id: string }[]).some((o) => o.id === mine.body.id));
});

test("offers need a brand (409 brand_required), active terms (400 terms_required) and an enabled advertiser (403)", async () => {
  const third = "third-shop.myshopify.com";
  const t = { iss: `https://${third}/admin`, dest: `https://${third}`, sub: "88" };
  await call("GET", "/bootstrap", undefined, t);
  assert.equal((await call("POST", "/advertiser/offers", OFFER, t)).status, 403);
  await call("POST", "/advertiser/enable", { acceptTerms: { version: V } }, t);
  const r = await call("POST", "/advertiser/offers", OFFER, t);
  assert.equal(r.status, 409);
  assert.equal(r.body.error, "brand_required");
  await pool.query("update t_legal_acceptance set revoked_at = now() where doc = 'advertiser_terms' and shop_id = $1", [shopId]);
  const r2 = await call("POST", "/advertiser/offers", OFFER);
  assert.equal(r2.status, 400);
  assert.equal(r2.body.error, "terms_required");
  // Pausing and ending stay possible without active terms (the safe direction).
  const live = ((await call("GET", "/advertiser/offers")).body as { id: string; status: string }[]).find((o) => o.status === "live")!;
  assert.equal((await call("POST", `/advertiser/offers/${live.id}/pause`)).body.status, "paused");
  assert.equal((await call("POST", `/advertiser/offers/${live.id}/resume`)).status, 400);
});

test("rejected brand: offers cannot be created (403 brand_not_allowed); rejection pauses waiting offers", async () => {
  await call("POST", "/advertiser/enable", { acceptTerms: { version: V } });
  const brandId = (await q<{ id: string }>(pool, "select id from t_partner_brand where shop_id = $1", [shopId]))[0].id;
  await pool.query("update t_partner_brand set review_status = 'pending' where id = $1", [brandId]);
  const p = await call("POST", "/advertiser/offers", { ...OFFER, title: "Waiting one" });
  assert.equal(p.body.status, "pending_review");
  await q(pool, "select fn_advertiser_review($1, false)", [brandId]);
  assert.equal((await q<{ status: string }>(pool, "select status from t_partner_deal where id = $1", [p.body.id]))[0].status, "paused");
  const r = await call("POST", "/advertiser/offers", OFFER);
  assert.equal(r.status, 403);
  assert.equal(r.body.error, "brand_not_allowed");
});

test("migration 014: defaults (validity 21, lift test off for legacy deals), validity config 21, functions service_role only", async () => {
  const cols = await q<{ column_name: string; column_default: string }>(pool, `select column_name, column_default from information_schema.columns
     where table_name = 't_partner_deal' and column_name in ('validity_days', 'lift_test', 'lift_control_bp') order by 1`);
  assert.deepEqual(cols.map((c) => [c.column_name, c.column_default]), [["lift_control_bp", "500"], ["lift_test", "false"], ["validity_days", "21"]]);
  const cfg = (await q<{ v: { default_validity_days: number; min_days_left_to_serve: number } }>(pool, "select value v from t_targeting_config where key = 'validity'"))[0].v;
  assert.equal(cfg.default_validity_days, 21);
  assert.equal(cfg.min_days_left_to_serve, 14);
  const fns = await q<{ sig: string; anon: boolean; svc: boolean }>(pool, `
    select p.oid::regprocedure::text sig, has_function_privilege('anon', p.oid, 'execute') anon,
           has_function_privilege('service_role', p.oid, 'execute') svc
      from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like 'fn_legal_%' or p.proname like 'fn_advertiser_%' or p.proname = 'fn_discount_guidance')`);
  assert.equal(fns.length, 19); // 18 from 014 + fn_advertiser_lift (021, WP21)
  for (const f of fns) {
    assert.equal(f.anon, false, f.sig);
    assert.equal(f.svc, true, f.sig);
  }
  // accepted_by must be digits (staff user id), never a name or email.
  await assert.rejects(pool.query(`insert into t_legal_acceptance (shop_id, doc, version, accepted_by) values ($1, 'host_terms', $2, 'ankit@example.com')`, [shopId, V]));
  // A founder edit of the validity default survives a re-apply of 014.
  await pool.query("update t_targeting_config set value = jsonb_set(value, '{default_validity_days}', '18') where key = 'validity'");
  await pool.query(readFileSync(join(SUPABASE_DIR, "migrations/20261128000014_u2_advertiser_terms.sql"), "utf8"));
  assert.equal((await q<{ v: { default_validity_days: number } }>(pool, "select value v from t_targeting_config where key = 'validity'"))[0].v.default_validity_days, 18);
});
