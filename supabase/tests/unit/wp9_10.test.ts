// WP9/WP10 unit tests (no DB): cost-aware GraphQL client, discount calls against recorded fixtures, code format,
// landing_site token extraction and webhook body scrubbing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { preWaitMs, projectedAvailable, ShopifyClient, ShopifyGraphqlError } from "../../functions/_shared/shopify.ts";
import {
  bulkAddCodes, cohortDiscountInput, createCohortDiscount, deleteRedeemCodes, findDiscountByCode, generateCode,
  generateCodes, isShoperksCode, listDiscountCodes, pollBulkCreation,
} from "../../functions/_shared/discounts.ts";
import {
  extractSp, lookupHostOrder, normalizeGraphqlOrder, normalizeWebhookOrder, publicId as ordersPublicId, refundAmount,
  scrubWebhookBody,
} from "../../functions/_shared/orders.ts";
import { publicId as apiPublicId } from "../../functions/api/lib/handlers.ts";
import { FakeAdmin, fixture } from "../lib/fake_admin.ts";

const SHOP = "adv.myshopify.com";
const client = (f: FakeAdmin, o: Record<string, unknown> = {}) =>
  new ShopifyClient(SHOP, f.token, { fetch: f.fetch, sleep: f.sleep, now: f.now, ...o });

// ---------------------------------------------------------------------------------------------- cost throttling
test("bucket math: projection restores linearly up to the max; pre-wait covers the deficit", () => {
  const b = { available: 100, maximum: 1000, restoreRate: 50, at: 0 };
  assert.equal(projectedAvailable(b, 2000), 200);
  assert.equal(projectedAvailable(b, 60_000), 1000);
  assert.equal(preWaitMs(b, 50, 0), 0);
  assert.equal(preWaitMs(b, 300, 0), 4050);            // (300 - 100) / 50 s + 50 ms
  assert.equal(preWaitMs(null, 300, 0), 0);
  assert.equal(preWaitMs({ ...b, available: 0 }, 5000, 0), 10_000, "capped at 10 s and at the bucket size");
});

test("cost-aware client: a burst of expensive polls never hits THROTTLED because it waits for the bucket", async () => {
  const f = new FakeAdmin(SHOP);
  f.bucket = { max: 1000, available: 1000, rate: 50, at: f.clock };
  const c = client(f);
  const d = await createCohortDiscount(c, { code: "SPAAAAAAAA", title: "t" });
  const bulk = await bulkAddCodes(c, d.discountGid, ["SPBBBBBBBB"]);
  for (let i = 0; i < 30; i++) await pollBulkCreation(c, bulk);   // 30 x 105 points >> 1000 bucket
  assert.equal(f.throttledAnswers, 0, "no THROTTLED answer");
  assert.ok(c.stats.waitedMs > 0, "the client waited");
  // Waited about the time the bucket needs: (30*105 + 20 - 1000) / 50 points per second.
  assert.ok(c.stats.waitedMs >= 40_000 && c.stats.waitedMs <= 50_000, `waited ${c.stats.waitedMs}`);
});

test("cost-aware client: THROTTLED (recorded fixture) is retried after the restore time; 429 honours Retry-After", async () => {
  const f = new FakeAdmin(SHOP);
  f.failNext("ShoperksBulkStatus", "throttle");
  const waits: number[] = [];
  const c = new ShopifyClient(SHOP, f.token, { fetch: f.fetch, now: f.now, sleep: async (ms) => { waits.push(ms); await f.sleep(ms); } });
  const st = await pollBulkCreation(c, "gid://shopify/DiscountRedeemCodeBulkCreation/404").catch((e) => e);
  assert.match(String(st), /bulk creation not found/);          // answered after the retry
  assert.equal(f.calls.filter((x) => x.op === "ShoperksBulkStatus").length, 2);
  const fx = fixture("throttled").extensions.cost;
  assert.ok(waits[0] >= Math.ceil((fx.requestedQueryCost - 1000) / 50), "waited a non-negative restore time");
  let n = 0;
  const waits2: number[] = [];
  const c2 = new ShopifyClient(SHOP, "t", {
    sleep: async (ms) => { waits2.push(ms); },
    fetch: async () => (++n === 1 ? new Response("", { status: 429, headers: { "Retry-After": "2" } }) : Response.json({ data: { ok: 1 } })),
  });
  assert.deepEqual(await c2.request("query X { ok }"), { ok: 1 });
  assert.deepEqual(waits2, [2000]);
});

test("idempotency: a mutation is NOT retried on HTTP 5xx or network errors (unknown outcome); queries are", async () => {
  const f = new FakeAdmin(SHOP);
  f.failNext("ShoperksCohortDiscount", "http500");
  await assert.rejects(createCohortDiscount(client(f), { code: "SPCCCCCCCC", title: "t" }),
    (e: unknown) => e instanceof ShopifyGraphqlError && e.unknownOutcome === true);
  assert.equal(f.calls.length, 1, "sent once");
  f.failNext("ShoperksBulkAdd", "network");
  await assert.rejects(bulkAddCodes(client(f), "gid://x", ["SPDDDDDDDD"]),
    (e: unknown) => e instanceof ShopifyGraphqlError && e.unknownOutcome === true);
  f.failNext("ShoperksDiscountByCode", "network");
  f.failNext("ShoperksDiscountByCode", "http500");
  assert.equal(await findDiscountByCode(client(f), "SPZZZZZZZZ"), null, "query retried twice, then answered");
  assert.equal(f.calls.filter((x) => x.op === "ShoperksDiscountByCode").length, 3);
});

test("MAX_COST_EXCEEDED and 401 are not retried", async () => {
  let n = 0;
  const c = new ShopifyClient(SHOP, "t", { sleep: async () => {}, fetch: async () => { n++; return Response.json(fixture("max_cost_exceeded")); } });
  await assert.rejects(c.request("query Big { x }"), /max_cost_exceeded/);
  assert.equal(n, 1);
  const f = new FakeAdmin(SHOP, "right-token");
  await assert.rejects(new ShopifyClient(SHOP, "wrong", { fetch: f.fetch, sleep: f.sleep }).request("query Q { x }"), /401/);
  assert.equal(f.calls.length, 0);
});

test("timeout aborts the attempt (JIT lookup budget)", async () => {
  const c = new ShopifyClient(SHOP, "t", {
    maxRetries: 0, timeoutMs: 50,
    fetch: (_u, init) => new Promise((_r, rej) => {
      const keep = setTimeout(() => {}, 5000);   // AbortSignal.timeout timers are unref'd in Node
      init?.signal?.addEventListener("abort", () => { clearTimeout(keep); rej(new Error("aborted")); });
    }),
  });
  const t0 = Date.now();
  await assert.rejects(c.request("query Slow { x }"), /network error/);
  assert.ok(Date.now() - t0 < 1000);
});

// ---------------------------------------------------------------------------------------------- discounts
test("codes: SP + 8 Crockford chars, optional prefix, no I L O U, unique batches", () => {
  const c = generateCode();
  assert.match(c, /^SP[0-9A-HJKMNP-TV-Z]{8}$/);
  assert.match(generateCode("glow"), /^GLOW-SP[0-9A-HJKMNP-TV-Z]{8}$/);
  assert.match(generateCode("bad prefix!"), /^SP/);
  assert.equal(generateCode(null, (n) => new Uint8Array(n).fill(255)), "SPZZZZZZZZ");
  const batch = generateCodes(250, "GLOW");
  assert.equal(new Set(batch).size, 250);
  assert.ok(batch.every(isShoperksCode));
});

test("cohort discount input: one discount per cohort, endsAt = cohort expiry, single use, all buyers via context", () => {
  const base = { cohort_no: 3, code_expires_at: "2026-12-26T00:00:00Z", title: "15% off", version: 2,
    discount_type: "percentage", discount_value: "15", redeem_min_subtotal: "999", combines_with: { shippingDiscounts: true } };
  const i = cohortDiscountInput(base, "GLOW-SPAAAAAAAA", "2026-11-28T00:00:00.000Z") as Record<string, any>;
  assert.equal(i.title, "Shoperks: 15% off v2 w3");
  assert.equal(i.endsAt, "2026-12-26T00:00:00.000Z");
  assert.equal(i.usageLimit, 1);
  assert.equal(i.appliesOncePerCustomer, true);
  assert.deepEqual(i.context, { all: "ALL" });
  assert.equal(i.customerSelection, undefined, "deprecated field not used");
  assert.deepEqual(i.customerGets, { value: { percentage: 0.15 }, items: { all: true } });
  assert.deepEqual(i.minimumRequirement, { subtotal: { greaterThanOrEqualToSubtotal: "999.00" } });
  assert.deepEqual(i.combinesWith, { orderDiscounts: false, productDiscounts: false, shippingDiscounts: true });
  const fixed = cohortDiscountInput({ ...base, discount_type: "fixed_amount", discount_value: 300, redeem_min_subtotal: 0 }, "SPX", "t") as Record<string, any>;
  assert.deepEqual(fixed.customerGets.value, { discountAmount: { amount: "300.00", appliesOnEachItem: false } });
  assert.equal(fixed.minimumRequirement, undefined);
  assert.throws(() => cohortDiscountInput({ ...base, discount_value: 0 }, "SPX", "t"));
  assert.throws(() => cohortDiscountInput({ ...base, discount_value: 150 }, "SPX", "t"));
});

test("create, find by code, bulk add (250 max), poll pages, delete by id, list codes against the fake", async () => {
  const f = new FakeAdmin(SHOP);
  f.bulkDelayPolls = 1;
  const c = client(f);
  const d = await createCohortDiscount(c, { code: "SPEEEEEEEE", title: "t" });
  assert.match(d.discountGid, /^gid:\/\/shopify\/DiscountCodeNode\//);
  assert.match(String(d.initialCodeGid), /^gid:\/\/shopify\/DiscountRedeemCode\//);
  assert.deepEqual(await findDiscountByCode(c, "speeeeeeee"), d, "case-insensitive lookup finds the same discount");
  await assert.rejects(createCohortDiscount(c, { code: "SPEEEEEEEE", title: "t" }), /user_errors: TAKEN/);
  await assert.rejects(bulkAddCodes(c, d.discountGid, generateCodes(251)), /1\.\.250/);
  const codes = generateCodes(230);
  const bulk = await bulkAddCodes(c, d.discountGid, [...codes, "SPEEEEEEEE"]);
  assert.equal((await pollBulkCreation(c, bulk)).done, false, "async: not done on the first poll");
  const st = await pollBulkCreation(c, bulk);
  assert.equal(st.done, true);
  assert.equal(st.results.length, 231, "paged through 3 pages of 100");
  assert.equal(st.results.filter((r) => r.gid).length, 230);
  assert.match(String(st.results.find((r) => r.code === "SPEEEEEEEE")?.error), /must be unique/);
  const listed = await listDiscountCodes(c, d.discountGid);
  assert.equal(listed.length, 231);
  const job = await deleteRedeemCodes(c, d.discountGid, [st.results[0].gid!]);
  assert.match(String(job), /^gid:\/\/shopify\/Job\//);
  assert.equal(f.codeCount(d.discountGid), 230);
  assert.ok(f.calls.filter((x) => x.op === "ShoperksBulkDelete").every((x) => !("search" in x.variables)), "never deletes by search");
});

// ---------------------------------------------------------------------------------------------- orders
test("extractSp: query, encoded redirect of an auto-apply link, double encoding, junk rejected", () => {
  const t = "0123456789abcdef";
  assert.equal(extractSp(`/?sp=${t}`), t);
  assert.equal(extractSp(`/products/x?utm_source=a&sp=${t}&b=2`), t);
  assert.equal(extractSp(`https://glow.example/?sp=${t}`), t);
  assert.equal(extractSp(`/discount/GLOW-SP7K3M9QXR?redirect=%2F%3Fsp%3D${t}`), t);
  assert.equal(extractSp(`/discount/X?redirect=${encodeURIComponent(`/discount/Y?redirect=${encodeURIComponent(`/?sp=${t}`)}`)}`), t);
  assert.equal(extractSp(`/?sp=${t.toUpperCase()}`), null, "only lower-case hex");
  assert.equal(extractSp(`/?sp=${t}0`), null, "exactly 16");
  assert.equal(extractSp(`/?sp=<script>`), null);
  assert.equal(extractSp(null), null);
  assert.equal(extractSp(42), null);
  assert.equal(extractSp("/" + "a".repeat(5000)), null);
});

test("scrub: stored order body keeps an allowlist, landing_site becomes {sp}, no PII or raw URL survives", () => {
  const raw = fixture("webhook_orders_create");
  const s = scrubWebhookBody("orders/create", raw);
  assert.deepEqual(Object.keys(s).sort(), ["admin_graphql_api_id", "cancelled_at", "created_at", "currency", "current_total_price",
    "discount_codes", "financial_status", "id", "landing_site", "total_price"]);
  assert.deepEqual(s.landing_site, { sp: "0123456789abcdef" });
  const txt = JSON.stringify(s);
  for (const bad of ["utm_source", "fbclid", "buyer", "example.com", "referring_site", "Main St", "Jane"]) {
    assert.ok(!txt.includes(bad), `stored body contains ${bad}`);
  }
  assert.deepEqual(scrubWebhookBody("orders/paid", { id: 1, landing_site: "/?x=1" }).landing_site, { sp: null });
  // Re-scrubbing a stored body (webhook_retry) keeps the token.
  assert.deepEqual(scrubWebhookBody("orders/paid", s).landing_site, { sp: "0123456789abcdef" });
  const r = scrubWebhookBody("refunds/create", fixture("webhook_refunds_create"));
  assert.ok(!JSON.stringify(r).includes("customer changed mind"));
  assert.deepEqual(Object.keys(r).sort(), ["created_at", "id", "order_id", "transactions"]);
  assert.deepEqual(scrubWebhookBody("app/scopes_update", { current: ["a"] }), { current: ["a"] }, "other topics untouched");
});

test("normalize: webhook and GraphQL orders give the same pid as the portal; big ids come from the gid", () => {
  const n = normalizeWebhookOrder("host.myshopify.com", scrubWebhookBody("orders/create", fixture("webhook_orders_create")))!;
  assert.equal(n.id, "6001234567890");
  assert.equal(n.pid, apiPublicId("shopify", "6001234567890", "host.myshopify.com"));
  assert.equal(ordersPublicId("shopify", "1", "a.myshopify.com"), apiPublicId("shopify", "1", "a.myshopify.com"));
  assert.equal(n.financialStatus, "paid");
  assert.equal(n.sp, "0123456789abcdef");
  assert.deepEqual(n.discountCodes, [{ code: "GLOW-SP7K3M9QXR", amount: "150.00" }]);
  const big = normalizeWebhookOrder("h.myshopify.com", { id: 820982911946154500, admin_graphql_api_id: "gid://shopify/Order/820982911946154508" })!;
  assert.equal(big.id, "820982911946154508");
  assert.equal(normalizeWebhookOrder("h.myshopify.com", { id: "abc" }), null);
  const g = normalizeGraphqlOrder("h.myshopify.com", fixture("orders_reconcile").data.orders.nodes[0])!;
  assert.equal(g.id, "148977776");
  assert.equal(g.financialStatus, "paid");
  assert.deepEqual(g.discountCodes, [{ code: "GLOW-SP7K3M9QXR", amount: null }]);
  assert.equal(g.totalPrice, "1499.00");
});

test("refund amount: successful refund transactions only", () => {
  assert.equal(refundAmount(fixture("webhook_refunds_create")), 200);
  assert.equal(refundAmount({ transactions: [{ kind: "sale", status: "success", amount: "9" }] }), 0);
  assert.equal(refundAmount({}), 0);
});

test("JIT lookup: finds the host's order by id with the recorded order shape; unknown order is null", async () => {
  const f = new FakeAdmin("host.myshopify.com");
  f.addOrder({ id: "5550001", total: "1499.00" });
  const c = new ShopifyClient("host.myshopify.com", f.token, { fetch: f.fetch, sleep: f.sleep });
  const o = await lookupHostOrder(c, "host.myshopify.com", "5550001");
  assert.equal(o?.pid, apiPublicId("shopify", "5550001", "host.myshopify.com"));
  assert.equal(o?.totalPrice, "1499.00");
  assert.deepEqual(o?.discountCodes, []);
  assert.equal(await lookupHostOrder(c, "host.myshopify.com", "5550002"), null);
  assert.equal(await lookupHostOrder(c, "host.myshopify.com", "1 or 1=1"), null);
  assert.deepEqual(f.calls.map((x) => x.variables.id), ["gid://shopify/Order/5550001", "gid://shopify/Order/5550002"]);
});

test("tomls: U2 profile active in both (read_orders, optional write_discounts, order and refund webhooks, no PII fields)", async () => {
  // U1 + U2 submission after the 2026-12-09 App Review pause (2.2.1 Use Shopify APIs): docs/v2/SUBMISSION_PLAN_U1U2.md.
  const { readFileSync } = await import("node:fs");
  const { join, dirname } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "shopify-app");
  const active = (t: string) => t.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
  const fieldsOf = (t: string) => [...active(t).matchAll(/include_fields = \[([^\]]*)\]/g)].map((m) => m[1].replace(/\s+/g, " ").trim());
  const files = ["shopify.app.shoperks.toml", "shopify.app.shoperks-dev.toml"];
  for (const f of files) {
    const t = active(readFileSync(join(root, f), "utf8"));
    assert.match(t, /^scopes = "read_orders"$/m, `${f}: read_orders is the only required scope`);
    assert.match(t, /^optional_scopes = \[ "write_discounts" \]$/m, `${f}: write_discounts stays optional`);
    assert.doesNotMatch(t, /read_all_orders|read_customers|write_orders/, `${f}: no broader scopes`);
    assert.match(t, /topics = \[ "orders\/create", "orders\/paid", "orders\/cancelled" \]/);
    assert.match(t, /topics = \[ "refunds\/create" \]/);
    for (const fld of ["admin_graphql_api_id", "current_total_price", "financial_status", "cancelled_at", "discount_codes", "landing_site", "transactions"]) {
      assert.ok(t.includes(`"${fld}"`), `${f}: include_fields has ${fld}`);
    }
    assert.ok(!/"(email|customer|shipping_address|billing_address|phone|referring_site|note|line_items)"/.test(t), `${f}: no PII fields`);
  }
  const [prod, dev] = files.map((f) => readFileSync(join(root, f), "utf8"));
  assert.deepEqual(fieldsOf(prod), fieldsOf(dev), "production and staging subscribe to the same fields");
  assert.doesNotMatch(prod, /xkzvpkompvtdgudtxmls|shoperks-staging/, "production config has no staging endpoint");
});
