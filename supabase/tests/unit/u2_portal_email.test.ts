// WP18/WP19 unit tests (no DB, no network): shop links, discount link probe, unsubscribe tokens, email senders
// (mock; Resend and SES only with a fake fetch, nothing is ever sent), reminder template.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { discountLink, extractSp, shopLink, withSp } from "../../functions/_shared/links.ts";
import { probeDiscountLink } from "../../functions/_shared/link_probe.ts";
import { signUnsubToken, verifyUnsubToken } from "../../functions/_shared/unsub.ts";
import {
  AllowlistSender, EmailSendError, type EmailMessage, MockSender, ResendSender, senderFromEnv, SesSender, sigv4Headers,
} from "../../functions/_shared/email.ts";
import { buildReminderEmail, daysLeft, useByDate } from "../../functions/_shared/reminder_email.ts";

const TOKEN = "0123456789abcdef";
const HASH = createHash("sha256").update("buyer@example.com").digest("hex");
const EM_DASH = String.fromCharCode(0x2014);

// ---------------------------------------------------------------- links
test("discount link: code with dashes and a prefix, sp in the redirect, survives double encoding", () => {
  const url = discountLink("Shop.Example.com", "SPK-AB12-xy", TOKEN)!;
  assert.equal(url, "https://shop.example.com/discount/SPK-AB12-xy?redirect=%2F%3Fsp%3D0123456789abcdef");
  const u = new URL(url);
  assert.equal(u.pathname, "/discount/SPK-AB12-xy");
  assert.equal(u.searchParams.get("redirect"), "/?sp=0123456789abcdef");
  assert.equal(extractSp(url), TOKEN, "token read back from the encoded redirect");
  assert.equal(extractSp(u.pathname + u.search), TOKEN, "also from a relative landing_site");
  // A landing URL after the store applied the redirect
  assert.equal(extractSp("/?sp=0123456789abcdef&utm_source=x"), TOKEN);
  // Encoding the whole link once more (e.g. inside another redirect) still decodes to the same token
  const twice = `/r?redirect=${encodeURIComponent(`/?sp=${TOKEN}`)}`;
  assert.equal(extractSp(twice), TOKEN);
});

test("discount link: unsafe codes are encoded, bad hosts and empty codes give no link, no token gives redirect=/", () => {
  assert.equal(discountLink("a.example.com", "A B/C?#&", null), "https://a.example.com/discount/A%20B%2FC%3F%23%26?redirect=%2F");
  assert.equal(discountLink("a.example.com", "X", "not-a-token"), "https://a.example.com/discount/X?redirect=%2F");
  assert.equal(discountLink("evil.com/path", "X", TOKEN), null);
  assert.equal(discountLink("localhost", "X", TOKEN), null);
  assert.equal(discountLink("a.example.com", "", TOKEN), null);
  assert.equal(discountLink("a.example.com", "X".repeat(65), TOKEN), null);
  assert.equal(extractSp("/?sp=ZZZ"), null);
  assert.equal(extractSp(null), null);
});

test("withSp keeps existing params, replaces an old sp, refuses non-https", () => {
  assert.equal(withSp("https://b.example/shop?ref=x", TOKEN), "https://b.example/shop?ref=x&sp=0123456789abcdef");
  assert.equal(withSp("https://b.example/?sp=aaaaaaaaaaaaaaaa", TOKEN), "https://b.example/?sp=0123456789abcdef");
  assert.equal(withSp("https://b.example", null), "https://b.example/");
  assert.equal(withSp("http://b.example", TOKEN), null);
  assert.equal(withSp("javascript:alert(1)", TOKEN), null);
  assert.equal(withSp("https://user:pw@b.example", TOKEN), null);
});

test("shopLink: auto only with a code and a valid host, otherwise plain link with sp (copy)", () => {
  const base = { host: "b.example.com", website: "https://b.example.com/", token: TOKEN };
  assert.deepEqual(shopLink({ ...base, mode: "auto", code: "C1" }),
    { url: "https://b.example.com/discount/C1?redirect=%2F%3Fsp%3D0123456789abcdef", mode: "auto" });
  assert.deepEqual(shopLink({ ...base, mode: "auto", code: null }), { url: "https://b.example.com/?sp=0123456789abcdef", mode: "copy" });
  assert.deepEqual(shopLink({ ...base, mode: "copy", code: "C1" }), { url: "https://b.example.com/?sp=0123456789abcdef", mode: "copy" });
  assert.deepEqual(shopLink({ ...base, host: null, mode: "auto", code: "C1" }), { url: "https://b.example.com/?sp=0123456789abcdef", mode: "copy" });
  assert.equal(shopLink({ mode: "copy", host: null, code: "C", website: "ftp://x", token: null }), null);
});

// ---------------------------------------------------------------- probe
function fakeFetch(status: number, location?: string, delayMs = 0) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fn = async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (delayMs) {
      await new Promise((resolve, reject) => {
        const t = setTimeout(resolve, delayMs);
        init?.signal?.addEventListener("abort", () => { clearTimeout(t); reject(Object.assign(new Error("aborted"), { name: "AbortError" })); });
      });
    }
    return new Response(status >= 300 && status < 400 ? null : "page", { status, headers: location ? { Location: location } : {} });
  };
  return { fn, calls };
}

test("probe: Online Store redirect to / on the same host is auto; request uses a fake code and redirect: manual", async () => {
  const f = fakeFetch(302, "https://shop.example.com/");
  const r = await probeDiscountLink("shop.example.com", f.fn);
  assert.equal(r.mode, "auto");
  assert.equal(f.calls[0].url, "https://shop.example.com/discount/SPPROBE?redirect=%2F");
  assert.equal(f.calls[0].init?.redirect, "manual");
  assert.equal((await probeDiscountLink("shop.example.com", fakeFetch(302, "/").fn)).mode, "auto", "relative Location");
  assert.equal((await probeDiscountLink("shop.example.com", fakeFetch(301, "/?foo=1").fn)).mode, "auto");
});

test("probe: 404, 200 page, other host, other path, no Location, timeout, network error and bad host are copy", async () => {
  const cases: [string, ReturnType<typeof fakeFetch>["fn"]][] = [
    ["not_redirect", fakeFetch(404).fn],
    ["not_redirect", fakeFetch(200).fn],
    ["other_host", fakeFetch(302, "https://elsewhere.example.com/").fn],
    ["other_path", fakeFetch(302, "https://shop.example.com/password").fn],
    ["no_location", fakeFetch(302).fn],
    ["network", async () => { throw new TypeError("dns"); }],
  ];
  for (const [why, fn] of cases) {
    const r = await probeDiscountLink("shop.example.com", fn);
    assert.deepEqual([r.mode, r.why], ["copy", why]);
  }
  const slow = await probeDiscountLink("shop.example.com", fakeFetch(302, "/", 500).fn, 20);
  assert.deepEqual([slow.mode, slow.why], ["copy", "timeout"]);
  assert.equal((await probeDiscountLink("not a host", fakeFetch(302, "/").fn)).why, "bad_host");
});

// ---------------------------------------------------------------- unsubscribe token
test("unsubscribe token: round trip, constant format, no email inside", async () => {
  const t = await signUnsubToken("s3cret", HASH);
  assert.match(t, /^[A-Za-z0-9_-]{80}\.[A-Za-z0-9_-]{43}$/);
  assert.ok(!t.includes("buyer"));
  assert.equal(await verifyUnsubToken("s3cret", t), HASH);
});

test("unsubscribe token: tampered, wrong secret, missing secret and garbage are refused", async () => {
  const t = await signUnsubToken("s3cret", HASH);
  const other = await signUnsubToken("s3cret", createHash("sha256").update("x").digest("hex"));
  assert.equal(await verifyUnsubToken("other", t), null);
  assert.equal(await verifyUnsubToken(undefined, t), null);
  assert.equal(await verifyUnsubToken("s3cret", `${other.split(".")[0]}.${t.split(".")[1]}`), null, "swapped hash");
  const flipped = t.slice(0, -1) + (t.endsWith("A") ? "B" : "A");
  assert.equal(await verifyUnsubToken("s3cret", flipped), null);
  for (const g of ["", "abc", "a.b", null, "x".repeat(300)]) assert.equal(await verifyUnsubToken("s3cret", g as string), null);
  await assert.rejects(signUnsubToken("", HASH));
  await assert.rejects(signUnsubToken("s", "nothex"));
});

// ---------------------------------------------------------------- senders
const MSG: EmailMessage = {
  to: "buyer@example.com", from: "Shoperks Rewards <rewards@mail.shoperks.in>", subject: "S", text: "T", html: "<p>H</p>",
  headers: { "List-Unsubscribe": "<https://x/unsubscribe?t=a>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  tags: { kind: "expiry_reminder", outbox: "7" }, idempotencyKey: "rem:7",
};

test("mock sender: keeps messages, one message per idempotency key, scripted failures", async () => {
  const m = new MockSender();
  const a = await m.send(MSG);
  const b = await m.send(MSG);
  assert.equal(a.id, b.id);
  assert.equal(m.sent.length, 1);
  assert.equal(m.real, false);
  m.failNext = 1;
  await assert.rejects(m.send({ ...MSG, idempotencyKey: "rem:8" }), EmailSendError);
});

test("resend sender (fake fetch): endpoint, auth, idempotency key, headers and tags in the body; error classes", async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const ok = async (url: string, init?: RequestInit) => { seen.push({ url, init: init! }); return Response.json({ id: "re_1" }); };
  const r = await new ResendSender("re_test_key", ok).send(MSG);
  assert.deepEqual(r, { id: "re_1", provider: "resend" });
  assert.equal(seen[0].url, "https://api.resend.com/emails");
  const h = new Headers(seen[0].init.headers);
  assert.equal(h.get("Authorization"), "Bearer re_test_key");
  assert.equal(h.get("Idempotency-Key"), "rem:7");
  const body = JSON.parse(String(seen[0].init.body));
  assert.deepEqual(body.to, ["buyer@example.com"]);
  assert.equal(body.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
  assert.deepEqual(body.tags, [{ name: "kind", value: "expiry_reminder" }, { name: "outbox", value: "7" }]);
  const s429 = new ResendSender("k", async () => new Response("{}", { status: 429 }));
  await assert.rejects(s429.send(MSG), (e: EmailSendError) => e.retryable === true);
  const s422 = new ResendSender("k", async () => new Response("{}", { status: 422 }));
  await assert.rejects(s422.send(MSG), (e: EmailSendError) => e.retryable === false);
  assert.throws(() => new ResendSender("", ok));
});

test("ses sender (fake fetch): SESv2 endpoint, SigV4 signature matches an independent computation", async () => {
  const creds = { region: "ap-south-1", accessKeyId: "AKIDEXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY" };
  const now = new Date("2026-11-28T10:00:00Z");
  const body = '{"a":1}';
  const hdr = await sigv4Headers(creds, "email.ap-south-1.amazonaws.com", "/v2/email/outbound-emails", body, now);
  // independent SigV4 with node:crypto
  const sha = (s: string) => createHash("sha256").update(s).digest("hex");
  const hm = (k: Buffer | string, s: string) => createHmac("sha256", k).update(s).digest();
  const canonical = ["POST", "/v2/email/outbound-emails", "", "content-type:application/json", "host:email.ap-south-1.amazonaws.com",
    `x-amz-content-sha256:${sha(body)}`, "x-amz-date:20261128T100000Z", "", "content-type;host;x-amz-content-sha256;x-amz-date", sha(body)].join("\n");
  const sts = ["AWS4-HMAC-SHA256", "20261128T100000Z", "20261128/ap-south-1/ses/aws4_request", sha(canonical)].join("\n");
  const k = hm(hm(hm(hm("AWS4" + creds.secretAccessKey, "20261128"), "ap-south-1"), "ses"), "aws4_request");
  const sig = createHmac("sha256", k).update(sts).digest("hex");
  assert.equal(hdr.authorization,
    `AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20261128/ap-south-1/ses/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=${sig}`);

  const seen: { url: string; init: RequestInit }[] = [];
  const s = new SesSender(creds, async (url, init) => { seen.push({ url, init: init! }); return Response.json({ MessageId: "ses-1" }); });
  assert.deepEqual(await s.send(MSG), { id: "ses-1", provider: "ses" });
  assert.equal(seen[0].url, "https://email.ap-south-1.amazonaws.com/v2/email/outbound-emails");
  const sent = JSON.parse(String(seen[0].init.body));
  assert.deepEqual(sent.Destination.ToAddresses, ["buyer@example.com"]);
  assert.ok(sent.Content.Simple.Headers.some((x: { Name: string }) => x.Name === "List-Unsubscribe"));
});

test("senderFromEnv: mock by default; allowlist sends only to listed addresses; staging without allowlist is mock", async () => {
  const neverCalled = async () => { throw new Error("network must not be used"); };
  assert.equal(senderFromEnv({}, neverCalled).name, "mock");
  assert.equal(senderFromEnv({ EMAIL_PROVIDER: "mock" }, neverCalled).name, "mock");
  assert.equal(senderFromEnv({ EMAIL_PROVIDER: "resend", RESEND_API_KEY: "k", SHOPERKS_ENV: "staging" }, neverCalled).name, "mock");
  assert.throws(() => senderFromEnv({ EMAIL_PROVIDER: "carrier-pigeon" }));
  const calls: string[] = [];
  const s = senderFromEnv({ EMAIL_PROVIDER: "resend", RESEND_API_KEY: "k", EMAIL_ALLOWLIST: "Tester@Shoperks.in, a@b.co" },
    async (_u, init) => { calls.push(JSON.parse(String(init!.body)).to[0]); return Response.json({ id: "re_x" }); }) as AllowlistSender;
  assert.equal(s.name, "resend+allowlist");
  assert.deepEqual(await s.send({ ...MSG, to: "tester@shoperks.in" }), { id: "re_x", provider: "resend" });
  assert.equal((await s.send(MSG)).provider, "mock", "not on the list: kept by the mock, not sent");
  assert.deepEqual(calls, ["tester@shoperks.in"]);
  assert.equal(s.mock.sent.length, 1);
});

// ---------------------------------------------------------------- template
const BASE = {
  outboxId: 42, to: "buyer@example.com", from: "Shoperks Rewards <rewards@mail.shoperks.in>", brand: "Glow & Co",
  title: "15% off <skincare>", code: "SPK-AB12", expiresAt: new Date("2026-12-15T12:00:00Z"), now: new Date("2026-11-28T12:00:00Z"),
  shopUrl: "https://glow.example.com/discount/SPK-AB12?redirect=%2F%3Fsp%3D0123456789abcdef", linkMode: "auto" as const,
  unsubscribePageUrl: "https://www.shoperks.in/unsubscribe.html?t=tok", unsubscribeOneClickUrl: "https://api.example/api/unsubscribe?t=tok",
  postalAddress: "Plot 1, Example Road",
};

test("reminder email: subject, code, use-by date in words, days left, link, unsubscribe, company details", () => {
  const m = buildReminderEmail(BASE);
  assert.equal(m.subject, "Your Glow & Co coupon expires on 15 December 2026");
  assert.match(m.text, /Code: SPK-AB12/);
  assert.match(m.text, /Use by 15 December 2026 \(17 days left\)/);
  assert.match(m.text, /your code is added for you\): https:\/\/glow\.example\.com\/discount\/SPK-AB12/);
  assert.match(m.text, /Unsubscribe: https:\/\/www\.shoperks\.in\/unsubscribe\.html\?t=tok/);
  assert.match(m.text, /SHOPERKS PRIVATE LIMITED \(CIN U62011DL2025PTC451768\), Plot 1, Example Road, New Delhi 110019, India/);
  assert.match(m.text, /This is the only one/);
  assert.equal(m.headers["List-Unsubscribe"], "<https://api.example/api/unsubscribe?t=tok>");
  assert.equal(m.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
  assert.equal(m.idempotencyKey, "rem:42");
  assert.match(m.html, /15% off &lt;skincare&gt;/, "HTML is escaped");
  assert.match(m.html, /Glow &amp; Co/);
  assert.match(m.html, /href="https:\/\/www\.shoperks\.in\/unsubscribe\.html\?t=tok"/);
  for (const part of [m.subject, m.text, m.html]) assert.ok(!part.includes(EM_DASH), "no em dash");
});

test("reminder email: copy mode asks to paste the code; no link still readable; date never after expiry anywhere", () => {
  const c = buildReminderEmail({ ...BASE, linkMode: "copy", shopUrl: "https://glow.example.com/?sp=0123456789abcdef" });
  assert.match(c.text, /Shop at Glow & Co: https:\/\/glow\.example\.com\/\?sp=0123456789abcdef\nPaste the code at checkout\./);
  const n = buildReminderEmail({ ...BASE, shopUrl: null });
  assert.match(n.text, /Paste the code at checkout on the Glow & Co website/);
  // 01:00 UTC on 15 Dec is still 14 Dec in UTC-12: we say 14 December (never later than the real expiry).
  assert.equal(useByDate(new Date("2026-12-15T01:00:00Z")), "14 December 2026");
  assert.equal(daysLeft(new Date("2026-12-01T00:00:00Z"), new Date("2026-11-30T01:00:00Z")), 0);
  assert.match(buildReminderEmail({ ...BASE, expiresAt: new Date("2026-11-29T13:00:00Z") }).text, /\(1 day left\)/);
});
