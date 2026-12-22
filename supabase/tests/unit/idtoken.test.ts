import { test } from "node:test";
import assert from "node:assert/strict";
import { bearerToken, IdTokenError, verifyIdToken } from "../../functions/_shared/idtoken.ts";
import { claims, FAKE_API_KEY, FAKE_SECRET, idToken, SHOP, signJwt } from "../lib/fixtures.ts";

const opts = { apiKey: FAKE_API_KEY, apiSecret: FAKE_SECRET };

async function rejects(token: string | null, code: string, o = opts) {
  await assert.rejects(verifyIdToken(token, o), (e: unknown) => e instanceof IdTokenError && e.code === code);
}

test("valid token returns the shop from dest", async () => {
  const v = await verifyIdToken(await idToken(), opts);
  assert.equal(v.shop, SHOP);
  assert.equal(v.claims.sub, "42");
});

test("bad signature (signed with another secret) rejected", async () => {
  await rejects(await idToken({}, "attacker-secret"), "bad_signature");
});

test("tampered payload rejected", async () => {
  const t = await idToken();
  const [h, , s] = t.split(".");
  const evil = Buffer.from(JSON.stringify(claims({ dest: "https://victim.myshopify.com", iss: "https://victim.myshopify.com/admin" }))).toString("base64url");
  await rejects(`${h}.${evil}.${s}`, "bad_signature");
});

test("expired token rejected", async () => {
  const now = Math.floor(Date.now() / 1000);
  await rejects(await idToken({ exp: now - 60 }), "expired");
});

test("not yet valid (nbf in the future) rejected", async () => {
  const now = Math.floor(Date.now() / 1000);
  await rejects(await idToken({ nbf: now + 120 }), "not_yet_valid");
});

test("wrong audience rejected", async () => {
  await rejects(await idToken({ aud: "some-other-app" }), "wrong_audience");
});

test("iss/dest host mismatch rejected", async () => {
  await rejects(await idToken({ iss: "https://other-shop.myshopify.com/admin" }), "iss_dest_mismatch");
});

test("iss must be exactly https://{shop}/admin (same host is not enough)", async () => {
  for (const iss of [`https://${SHOP}`, `https://${SHOP}/`, `https://${SHOP}/checkout`, `https://${SHOP}/checkouts`,
    `https://${SHOP}/admin/`, `https://${SHOP}/admin?x=1`, `https://${SHOP}:8443/admin`, `http://${SHOP}/admin`,
    `https://user@${SHOP}/admin`, undefined, null, 1]) {
    await rejects(await idToken({ iss }), "iss_dest_mismatch");
  }
});

test("dest must be exactly https://{shop}, no path", async () => {
  for (const dest of [`https://${SHOP}/`, `https://${SHOP}/admin`, `https://${SHOP}/checkout`, `https://${SHOP}?x=1`,
    `https://${SHOP}:8443`, `http://${SHOP}`, `https://user@${SHOP}`, SHOP, undefined, null]) {
    await rejects(await idToken({ dest }), "bad_shop");
  }
});

test("dest that is not a myshopify domain rejected", async () => {
  await rejects(await idToken({ iss: "https://evil.example.com/admin", dest: "https://evil.example.com" }), "bad_shop");
});

test("alg none and RS256 headers rejected", async () => {
  const none = (await signJwt(claims(), FAKE_SECRET, { alg: "none" }));
  await rejects(none, "bad_alg");
  await rejects(await signJwt(claims(), FAKE_SECRET, { alg: "RS256" }), "bad_alg");
});

test("malformed and missing tokens rejected", async () => {
  await rejects(null, "missing");
  await rejects("abc.def", "malformed");
  await rejects("a.b.", "malformed");
  await rejects("!!!.???.###", "malformed");
});

test("missing secret fails closed", async () => {
  await rejects(await idToken(), "bad_signature", { apiKey: FAKE_API_KEY, apiSecret: "" });
});

test("small clock skew tolerated (5 s leeway)", async () => {
  const now = Math.floor(Date.now() / 1000);
  const v = await verifyIdToken(await idToken({ nbf: now + 3 }), opts);
  assert.equal(v.shop, SHOP);
});

test("bearerToken parses the Authorization header", () => {
  assert.equal(bearerToken("Bearer abc.def.ghi"), "abc.def.ghi");
  assert.equal(bearerToken("bearer  x"), "x");
  assert.equal(bearerToken("Basic x"), null);
  assert.equal(bearerToken(null), null);
});
