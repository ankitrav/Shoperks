// Signed unsubscribe tokens (SCOPE_U2 5.2): base64url(contact_hash bytes) + "." + base64url(HMAC-SHA256(secret,
// contact_hash hex)). No email in the token; the check is constant time. A token without a secret never verifies.

import { base64UrlToBytes, bytesToBase64Url, hmacSha256, timingSafeEqual } from "./hmac.ts";

const HASH_RE = /^[0-9a-f]{64}$/;

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function bytesToHex(b: Uint8Array): string {
  return Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join("");
}

export async function signUnsubToken(secret: string, contactHash: string): Promise<string> {
  if (!secret) throw new Error("UNSUB_SECRET missing");
  if (!HASH_RE.test(contactHash)) throw new Error("bad contact hash");
  const mac = bytesToBase64Url(await hmacSha256(secret, contactHash));
  return `${bytesToBase64Url(hexToBytes(contactHash))}.${mac}`;
}

/** The contact hash when the token is genuine, else null. */
export async function verifyUnsubToken(secret: string | undefined, token: string | null | undefined): Promise<string | null> {
  if (!secret || !token || token.length > 200) return null;
  const m = /^([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/.exec(token.trim());
  if (!m) return null;
  let hash: string;
  try {
    hash = bytesToHex(base64UrlToBytes(m[1]));
  } catch {
    return null;
  }
  if (!HASH_RE.test(hash)) return null;
  const expected = bytesToBase64Url(await hmacSha256(secret, hash));
  return timingSafeEqual(expected, m[2]) ? hash : null;
}
