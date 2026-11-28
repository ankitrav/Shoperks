import { test } from "node:test";
import assert from "node:assert/strict";
import { hmacSha256Base64, sha256Hex, timingSafeEqual, verifyShopifyWebhook } from "../../functions/_shared/hmac.ts";
import { decryptFromBase64, encryptToBase64, importAesKey } from "../../functions/_shared/crypto.ts";
import { missingScopes, parseScopes } from "../../functions/_shared/tokens.ts";
import { shopifyGraphql, throttleWaitMs } from "../../functions/_shared/shopify.ts";
import { subPath } from "../../functions/_shared/http.ts";
import { normalizeShopDomain } from "../../functions/_shared/shop.ts";
import { testKeyB64 } from "../lib/fixtures.ts";
import { createHash, createHmac } from "node:crypto";

test("webhook HMAC matches Node's reference implementation and fails closed", async () => {
  const raw = new TextEncoder().encode('{"id":1}');
  const ref = createHmac("sha256", "s3cret").update(raw).digest("base64");
  assert.equal(await hmacSha256Base64("s3cret", raw), ref);
  assert.equal(await verifyShopifyWebhook("s3cret", raw, ref), true);
  assert.equal(await verifyShopifyWebhook("s3cret", raw, ref.slice(0, -2) + "AA"), false);
  assert.equal(await verifyShopifyWebhook(undefined, raw, ref), false);
  assert.equal(await verifyShopifyWebhook("s3cret", raw, null), false);
});

test("timingSafeEqual", () => {
  assert.equal(timingSafeEqual("abc", "abc"), true);
  assert.equal(timingSafeEqual("abc", "abd"), false);
  assert.equal(timingSafeEqual("abc", "abcd"), false);
});

test("sha256Hex matches the api contact hash format", async () => {
  assert.equal(await sha256Hex("a@b.co"), createHash("sha256").update("a@b.co").digest("hex"));
});

test("AES-GCM round trip, random IV, AAD binding, tamper detection", async () => {
  const key = await importAesKey(testKeyB64());
  const a = await encryptToBase64(key, "shpat_secret", "shop:1:access");
  const b = await encryptToBase64(key, "shpat_secret", "shop:1:access");
  assert.notEqual(a, b, "random IV");
  assert.ok(!Buffer.from(a, "base64").toString("latin1").includes("shpat_secret"));
  assert.equal(await decryptFromBase64(key, a, "shop:1:access"), "shpat_secret");
  await assert.rejects(decryptFromBase64(key, a, "shop:2:access"), "AAD bound to shop");
  const bytes = Buffer.from(a, "base64");
  bytes[bytes.length - 1] ^= 1;
  await assert.rejects(decryptFromBase64(key, bytes.toString("base64"), "shop:1:access"));
  const other = await importAesKey(testKeyB64());
  await assert.rejects(decryptFromBase64(other, a, "shop:1:access"));
});

test("AES key validation", async () => {
  await assert.rejects(importAesKey(undefined));
  await assert.rejects(importAesKey(Buffer.alloc(16).toString("base64")));
});

test("scopes: write implies read, missing computed", () => {
  assert.ok(parseScopes("write_discounts").has("read_discounts"));
  assert.deepEqual(missingScopes("", ""), []);
  assert.deepEqual(missingScopes("read_orders", "read_orders"), []);
  assert.deepEqual(missingScopes("write_orders", "read_orders"), []);
  assert.deepEqual(missingScopes("read_orders", "read_orders,write_discounts"), ["write_discounts"]);
});

test("subPath strips the function prefix", () => {
  assert.equal(subPath("/functions/v1/admin/bootstrap", "admin"), "/bootstrap");
  assert.equal(subPath("/admin/host/brands/12", "admin"), "/host/brands/12");
  assert.equal(subPath("/admin", "admin"), "/");
  assert.equal(subPath("/jobs/token_keepalive/", "jobs"), "/token_keepalive");
});

test("shop domain validation", () => {
  assert.equal(normalizeShopDomain(" Test-Shop.myshopify.com "), "test-shop.myshopify.com");
  assert.equal(normalizeShopDomain("evil.com"), null);
  assert.equal(normalizeShopDomain("a.myshopify.com.evil.com"), null);
});

test("GraphQL client retries THROTTLED using throttleStatus, then succeeds", async () => {
  let n = 0;
  const waits: number[] = [];
  const fetch = async () => {
    n++;
    if (n === 1) {
      return Response.json({
        errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }],
        extensions: { cost: { requestedQueryCost: 100, throttleStatus: { maximumAvailable: 2000, currentlyAvailable: 50, restoreRate: 100 } } },
      });
    }
    if (n === 2) return new Response("busy", { status: 503 });
    return Response.json({ data: { ok: true } });
  };
  const d = await shopifyGraphql("s.myshopify.com", "tok", "{ ok }", {}, { fetch, sleep: async (ms) => { waits.push(ms); } });
  assert.deepEqual(d, { ok: true });
  assert.equal(n, 3);
  assert.equal(waits[0], 600); // (100 - 50) / 100 s + 100 ms
  assert.equal(throttleWaitMs({}, 2), 2000);
});

test("GraphQL client gives up after maxRetries and does not retry 401", async () => {
  let n = 0;
  await assert.rejects(shopifyGraphql("s.myshopify.com", "t", "{x}", {}, {
    fetch: async () => { n++; return new Response("", { status: 429 }); }, sleep: async () => {}, maxRetries: 2,
  }));
  assert.equal(n, 3);
  n = 0;
  await assert.rejects(shopifyGraphql("s.myshopify.com", "t", "{x}", {}, {
    fetch: async () => { n++; return new Response("", { status: 401 }); }, sleep: async () => {},
  }));
  assert.equal(n, 1);
});

test("config metafield: $app:shoperks / config / json {enabled}", async () => {
  const { setConfigMetafield, configMetafieldInput } = await import("../../functions/_shared/metafield.ts");
  assert.deepEqual(configMetafieldInput("gid://shopify/Shop/1", false),
    { ownerId: "gid://shopify/Shop/1", namespace: "$app:shoperks", key: "config", type: "json", value: '{"enabled":false}' });
  let vars: Record<string, unknown> | undefined;
  await setConfigMetafield(async (_q, v) => { vars = v; return { metafieldsSet: { userErrors: [] } }; }, "gid://shopify/Shop/1", true);
  assert.equal((vars!.metafields as { value: string }[])[0].value, '{"enabled":true}');
  await assert.rejects(setConfigMetafield(async () => ({ metafieldsSet: { userErrors: [{ message: "bad" }] } }), "gid://shopify/Shop/1", true), /bad/);
  await assert.rejects(setConfigMetafield(async () => ({}), "not-a-gid", true), /invalid shop gid/);
});

test("env: prod only on the production project, staging only when declared, else misconfigured (WP15)", async () => {
  const { resolveShoperksEnv } = await import("../../functions/_shared/env.ts");
  const PROD_URL = "https://uaokecumrzewyrtxzxov.supabase.co";
  const STG_URL = "https://abcdefghijklmnopqrst.supabase.co";
  const DEV_KEY = "638b85987e4955599379b57b398ed873";
  const PROD_KEY = "f8fafa2631a520fdb037fa9649af2d95";
  assert.equal(resolveShoperksEnv({ supabaseUrl: PROD_URL, apiKey: PROD_KEY }), "prod");
  assert.equal(resolveShoperksEnv({ supabaseUrl: PROD_URL + "/", shoperksEnv: "prod", apiKey: PROD_KEY }), "prod");
  assert.equal(resolveShoperksEnv({ supabaseUrl: STG_URL, shoperksEnv: "staging", apiKey: DEV_KEY }), "staging");
  assert.equal(resolveShoperksEnv({ supabaseUrl: STG_URL, apiKey: DEV_KEY }), "misconfigured", "staging project without SHOPERKS_ENV");
  assert.equal(resolveShoperksEnv({ supabaseUrl: PROD_URL, shoperksEnv: "staging", apiKey: DEV_KEY }), "misconfigured", "SHOPERKS_ENV=staging on prod");
  assert.equal(resolveShoperksEnv({ supabaseUrl: STG_URL, shoperksEnv: "staging", apiKey: PROD_KEY }), "misconfigured", "staging with the prod client id");
  assert.equal(resolveShoperksEnv({ supabaseUrl: STG_URL, shoperksEnv: "staging" }), "misconfigured", "no client id");
  assert.equal(resolveShoperksEnv({ supabaseUrl: STG_URL, shoperksEnv: "other", apiKey: DEV_KEY }), "misconfigured");
  assert.equal(resolveShoperksEnv({ supabaseUrl: "https://uaokecumrzewyrtxzxov.supabase.co.evil.test", apiKey: PROD_KEY }), "misconfigured");
  assert.equal(resolveShoperksEnv({ supabaseUrl: undefined, apiKey: PROD_KEY }), "misconfigured");
  assert.equal(resolveShoperksEnv({ supabaseUrl: "not a url" }), "misconfigured");
});

test("config metafield value per env: prod unchanged, staging adds env, misconfigured throws before Shopify", async () => {
  const { configValue, setConfigMetafield } = await import("../../functions/_shared/metafield.ts");
  const { MisconfiguredEnvError } = await import("../../functions/_shared/env.ts");
  assert.equal(configValue(true), '{"enabled":true}');
  assert.equal(configValue(false, "prod"), '{"enabled":false}');
  assert.equal(configValue(true, "staging"), '{"enabled":true,"env":"staging"}');
  assert.equal(configValue(false, "staging"), '{"enabled":false,"env":"staging"}');
  assert.throws(() => configValue(true, "misconfigured"), MisconfiguredEnvError);
  let calls = 0;
  await assert.rejects(setConfigMetafield(async () => { calls++; return {}; }, "gid://shopify/Shop/1", true, "misconfigured"), MisconfiguredEnvError);
  assert.equal(calls, 0);
});

test("gdpr orders_to_redact pid encoding matches the api's publicId (review L1)", async () => {
  const { shopifyOrderPid } = await import("../../functions/gdpr/handler.ts");
  const { publicId } = await import("../../functions/api/lib/handlers.ts");
  for (const [o, s] of [["7325187703064", "a-b.myshopify.com"], ["1", "x.myshopify.com"], ["99999999999", "zz9.myshopify.com"]]) {
    assert.equal(shopifyOrderPid(o, s), publicId("shopify", o, s));
  }
});

test("supabase/config.toml turns verify_jwt off for every function that authenticates itself (review L10)", async () => {
  const { readFileSync } = await import("node:fs");
  const toml = readFileSync(new URL("../../config.toml", import.meta.url), "utf8");
  for (const fn of ["api", "gdpr", "webhooks", "admin", "jobs"]) {
    assert.match(toml, new RegExp(`\\[functions\\.${fn}\\]\\s*\\nverify_jwt = false`), fn);
  }
  assert.doesNotMatch(toml, /\u2014/);
});
