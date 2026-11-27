// AES-256-GCM for secrets at rest (Shopify tokens, later payout details).
// Format: 12-byte random IV || ciphertext+tag, transported as base64. Key: 32 random bytes, base64,
// from an edge secret (TOKEN_ENC_KEY). Generate one with:
//   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"

import { base64ToBytes, bytesToBase64 } from "./hmac.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

export async function importAesKey(b64Key: string | undefined): Promise<CryptoKey> {
  if (!b64Key) throw new Error("encryption key not configured");
  let raw: Uint8Array;
  try {
    raw = base64ToBytes(b64Key.trim());
  } catch {
    throw new Error("encryption key is not base64");
  }
  if (raw.length !== 32) throw new Error("encryption key must be 32 bytes");
  return await crypto.subtle.importKey("raw", raw as BufferSource, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function encryptToBase64(key: CryptoKey, plaintext: string, aad?: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const params: AesGcmParams = { name: "AES-GCM", iv };
  if (aad) params.additionalData = enc.encode(aad);
  const ct = new Uint8Array(await crypto.subtle.encrypt(params, key, enc.encode(plaintext)));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv, 0);
  out.set(ct, iv.length);
  return bytesToBase64(out);
}

export async function decryptFromBase64(key: CryptoKey, b64: string, aad?: string): Promise<string> {
  const all = base64ToBytes(b64);
  if (all.length < 12 + 16) throw new Error("ciphertext too short");
  const params: AesGcmParams = { name: "AES-GCM", iv: all.subarray(0, 12) as BufferSource };
  if (aad) params.additionalData = enc.encode(aad);
  const pt = await crypto.subtle.decrypt(params, key, all.subarray(12) as BufferSource);
  return dec.decode(pt);
}
