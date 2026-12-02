// Signed unsubscribe tokens (SCOPE_U2 5.2). No email in the token and, since review U2 L1, no plain hash of it either:
//
//   token = base64url(iv || AES-256-GCM(kEnc, contact_hash bytes)) + "." + base64url(HMAC-SHA256(kMac, first part))
//   kEnc  = HMAC-SHA256(secret, "shoperks-unsub-enc-v2"),  kMac = HMAC-SHA256(secret, "shoperks-unsub-mac-v2")
//
// The first part is random-looking (fresh 12-byte IV per token): a mail scanner, a log or anyone the mail is forwarded
// to cannot confirm a guessed address offline or link it to other systems that use SHA-256 of an email. The MAC is
// checked in constant time before anything is decrypted. A token without a secret never verifies.

import { base64UrlToBytes, bytesToBase64Url, hmacSha256, timingSafeEqual } from "./hmac.ts";

const HASH_RE = /^[0-9a-f]{64}$/;
const TOKEN_RE = /^([A-Za-z0-9_-]{80})\.([A-Za-z0-9_-]{43})$/;
const IV_BYTES = 12;

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function bytesToHex(b: Uint8Array): string {
  return Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join("");
}

async function encKey(secret: string): Promise<CryptoKey> {
  const raw = await hmacSha256(secret, "shoperks-unsub-enc-v2");
  return await crypto.subtle.importKey("raw", raw as BufferSource, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}
async function macOf(secret: string, part: string): Promise<string> {
  const k = bytesToHex(await hmacSha256(secret, "shoperks-unsub-mac-v2"));
  return bytesToBase64Url(await hmacSha256(k, part));
}

export async function signUnsubToken(secret: string, contactHash: string): Promise<string> {
  if (!secret) throw new Error("UNSUB_SECRET missing");
  if (!HASH_RE.test(contactHash)) throw new Error("bad contact hash");
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await encKey(secret), hexToBytes(contactHash) as BufferSource));
  const body = new Uint8Array(IV_BYTES + ct.length);
  body.set(iv);
  body.set(ct, IV_BYTES);
  const part = bytesToBase64Url(body);
  return `${part}.${await macOf(secret, part)}`;
}

/** The contact hash when the token is genuine, else null. */
export async function verifyUnsubToken(secret: string | undefined, token: string | null | undefined): Promise<string | null> {
  if (!secret || !token || token.length > 200) return null;
  const m = TOKEN_RE.exec(token.trim());
  if (!m) return null;
  if (!timingSafeEqual(await macOf(secret, m[1]), m[2])) return null;
  try {
    const body = base64UrlToBytes(m[1]);
    const pt = new Uint8Array(await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: body.subarray(0, IV_BYTES) as BufferSource }, await encKey(secret), body.subarray(IV_BYTES) as BufferSource));
    const hash = bytesToHex(pt);
    return HASH_RE.test(hash) ? hash : null;
  } catch {
    return null;
  }
}
