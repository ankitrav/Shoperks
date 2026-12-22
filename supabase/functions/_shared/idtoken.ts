// Shopify ID token (session token) validation, per
// https://shopify.dev/docs/apps/build/authentication-authorization/session-tokens
// HS256 signed with the app's client secret. Checks: alg, signature, exp (future), nbf (past),
// aud == client id, dest is exactly https://{shop}.myshopify.com, iss is exactly {dest}/admin (Shopify security
// guidance, December 2026: comparing hostnames alone also accepts tokens minted for other surfaces, e.g. checkout).

import { base64UrlToBytes, hmacSha256, timingSafeEqual } from "./hmac.ts";
import { normalizeShopDomain } from "./shop.ts";

export interface IdTokenClaims {
  iss: string;
  dest: string;
  aud: string;
  sub?: string;
  exp: number;
  nbf: number;
  iat?: number;
  jti?: string;
  sid?: string;
  [k: string]: unknown;
}

export interface VerifiedIdToken {
  shop: string;          // e.g. example.myshopify.com (from dest)
  claims: IdTokenClaims;
  raw: string;           // the token itself, used as subject_token in token exchange
}

export type IdTokenErrorCode =
  | "missing" | "malformed" | "bad_alg" | "bad_signature" | "expired" | "not_yet_valid"
  | "wrong_audience" | "iss_dest_mismatch" | "bad_shop";

export class IdTokenError extends Error {
  code: IdTokenErrorCode;
  constructor(code: IdTokenErrorCode) {
    super(`invalid id token: ${code}`);
    this.code = code;
  }
}

export interface VerifyOptions {
  apiKey: string;         // client_id
  apiSecret: string;      // client secret
  nowSec?: number;        // injectable clock for tests
  leewaySec?: number;     // clock skew allowance (default 5 s)
}

const dec = new TextDecoder();

function parseJson(segment: string): Record<string, unknown> {
  try {
    const v = JSON.parse(dec.decode(base64UrlToBytes(segment)));
    if (typeof v !== "object" || v === null) throw new Error("not object");
    return v as Record<string, unknown>;
  } catch {
    throw new IdTokenError("malformed");
  }
}

function hostOf(u: unknown): string | null {
  if (typeof u !== "string") return null;
  try {
    return new URL(u).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function bearerToken(authHeader: string | null): string | null {
  if (!authHeader) return null;
  const m = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return m ? m[1].trim() : null;
}

export async function verifyIdToken(token: string | null | undefined, opts: VerifyOptions): Promise<VerifiedIdToken> {
  if (!token) throw new IdTokenError("missing");
  if (!opts.apiSecret || !opts.apiKey) throw new IdTokenError("bad_signature"); // fail closed
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((p) => p === "")) throw new IdTokenError("malformed");
  const [h, p, s] = parts;

  const header = parseJson(h);
  if (header.alg !== "HS256") throw new IdTokenError("bad_alg");

  let sig: Uint8Array;
  try {
    sig = base64UrlToBytes(s);
  } catch {
    throw new IdTokenError("malformed");
  }
  const expected = await hmacSha256(opts.apiSecret, `${h}.${p}`);
  if (!timingSafeEqual(expected, sig)) throw new IdTokenError("bad_signature");

  const claims = parseJson(p) as unknown as IdTokenClaims;
  const now = opts.nowSec ?? Math.floor(Date.now() / 1000);
  const leeway = opts.leewaySec ?? 5;
  if (typeof claims.exp !== "number" || claims.exp <= now - leeway) throw new IdTokenError("expired");
  if (typeof claims.nbf !== "number" || claims.nbf > now + leeway) throw new IdTokenError("not_yet_valid");

  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(opts.apiKey)) throw new IdTokenError("wrong_audience");

  const shop = normalizeShopDomain(hostOf(claims.dest));
  if (!shop) throw new IdTokenError("bad_shop");
  // Exact strings, not parsed URLs: no path, port, query, trailing slash or other scheme is accepted.
  if (claims.dest !== `https://${shop}`) throw new IdTokenError("bad_shop");
  if (claims.iss !== `https://${shop}/admin`) throw new IdTokenError("iss_dest_mismatch");

  return { shop, claims, raw: token };
}
