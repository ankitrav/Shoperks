// Fixtures for unit tests: fake Shopify ID tokens (signed with a fake secret), webhook HMACs,
// a fake Shopify OAuth/GraphQL server and an AES key.

import { bytesToBase64, bytesToBase64Url, hmacSha256, hmacSha256Base64 } from "../../functions/_shared/hmac.ts";
import { importAesKey } from "../../functions/_shared/crypto.ts";

export const FAKE_API_KEY = "test-client-id-0000";
export const FAKE_SECRET = "test-client-secret-not-real";
export const SHOP = "test-shop.myshopify.com";

const enc = new TextEncoder();
const b64url = (o: unknown) => bytesToBase64Url(enc.encode(JSON.stringify(o)));

export async function signJwt(payload: Record<string, unknown>, secret = FAKE_SECRET, header: Record<string, unknown> = { alg: "HS256", typ: "JWT" }) {
  const h = b64url(header);
  const p = b64url(payload);
  const sig = bytesToBase64Url(await hmacSha256(secret, `${h}.${p}`));
  return `${h}.${p}.${sig}`;
}

export function claims(over: Record<string, unknown> = {}, nowSec = Math.floor(Date.now() / 1000)) {
  return {
    iss: `https://${SHOP}/admin`,
    dest: `https://${SHOP}`,
    aud: FAKE_API_KEY,
    sub: "42",
    exp: nowSec + 60,
    nbf: nowSec - 5,
    iat: nowSec - 5,
    jti: crypto.randomUUID(),
    sid: "session-1",
    ...over,
  };
}

export async function idToken(over: Record<string, unknown> = {}, secret = FAKE_SECRET) {
  return await signJwt(claims(over), secret);
}

export async function webhookRequest(opts: {
  url?: string; body: unknown; topic: string; shop?: string; id?: string; secret?: string; badHmac?: boolean;
  triggeredAt?: string;
}): Promise<Request> {
  const raw = JSON.stringify(opts.body);
  let hmac = await hmacSha256Base64(opts.secret ?? FAKE_SECRET, raw);
  if (opts.badHmac) hmac = await hmacSha256Base64("wrong-secret", raw);
  return new Request(opts.url ?? "http://localhost/functions/v1/webhooks", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Shopify-Hmac-SHA256": hmac,
      "X-Shopify-Topic": opts.topic,
      "X-Shopify-Shop-Domain": opts.shop ?? SHOP,
      "X-Shopify-Webhook-Id": opts.id ?? crypto.randomUUID(),
      ...(opts.triggeredAt ? { "X-Shopify-Triggered-At": opts.triggeredAt } : {}),
    },
    body: raw,
  });
}

export function testKeyB64(): string {
  return bytesToBase64(crypto.getRandomValues(new Uint8Array(32)));
}

export async function testKey(): Promise<CryptoKey> {
  return await importAesKey(testKeyB64());
}

/** Fake Shopify: token exchange, refresh and GraphQL shop query. Counts calls. */
export class FakeShopify {
  calls = { exchange: 0, refresh: 0, graphql: 0 };
  seq = 0;
  scope = "";
  delayMs = 0;
  failExchange = false;
  failRefresh = false;                 // refresh answers 400 invalid_grant (revoked refresh token)
  revoked = new Set<string>();         // access tokens GraphQL answers 401 for
  devStore = true;
  lastExchangeBody: Record<string, string> | null = null;
  issued: string[] = [];

  fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (url.endsWith("/admin/oauth/access_token")) {
      if (body.grant_type === "refresh_token") {
        this.calls.refresh++;
        if (this.failRefresh) return new Response('{"error":"invalid_grant"}', { status: 400 });
      } else {
        this.calls.exchange++;
        this.lastExchangeBody = body;
        if (this.failExchange) return new Response('{"error":"invalid_subject_token"}', { status: 400 });
      }
      this.seq++;
      const access = `shpat_access_${this.seq}`;
      this.issued.push(access);
      return Response.json({
        access_token: access, expires_in: 3600, refresh_token: `shprt_refresh_${this.seq}`,
        refresh_token_expires_in: 7776000, scope: this.scope,
      });
    }
    if (url.includes("/graphql.json")) {
      this.calls.graphql++;
      const token = new Headers(init?.headers).get("X-Shopify-Access-Token") ?? "";
      if (this.revoked.has(token)) return new Response('{"errors":"Invalid API key or access token"}', { status: 401 });
      return Response.json({
        data: { shop: { id: "gid://shopify/Shop/1", name: "Test Shop", currencyCode: "INR", ianaTimezone: "Asia/Kolkata", plan: { partnerDevelopment: this.devStore } } },
      });
    }
    return new Response("not found", { status: 404 });
  };
}
