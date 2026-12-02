// Provider-agnostic email sender (SCOPE_U2 5.2). Deno (jobs function) and Node 22 (tests).
//
//   EMAIL_PROVIDER = mock (default) | resend | ses
//   EMAIL_FROM      sender, default "Shoperks Rewards <rewards@mail.shoperks.in>"
//   RESEND_API_KEY  for resend           (POST https://api.resend.com/emails, Idempotency-Key header)
//   AWS_REGION, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY[, AWS_SESSION_TOKEN] for ses (SESv2 SendEmail, SigV4)
//   EMAIL_ALLOWLIST comma list: when set, only these addresses reach the real provider, the rest go to the mock
//   SHOPERKS_ENV=staging with a real provider and no allowlist: everything goes to the mock (staging never mails
//   real buyers).
// Tests use MockSender only, or a real sender with an injected fake fetch: no email is ever sent from tests.

export interface EmailMessage {
  to: string;
  from: string;
  subject: string;
  text: string;
  html: string;
  headers: Record<string, string>;
  tags: Record<string, string>;
  idempotencyKey: string;
}

export interface SendResult {
  id: string;
  provider: string;
}

export interface EmailSender {
  name: string;
  /** true when messages can reach a real inbox (resend, ses); false for the mock. */
  real: boolean;
  send(m: EmailMessage): Promise<SendResult>;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export const DEFAULT_FROM = "Shoperks Rewards <rewards@mail.shoperks.in>";

export class EmailSendError extends Error {
  retryable: boolean;
  constructor(message: string, retryable: boolean) {
    super(message);
    this.name = "EmailSendError";
    this.retryable = retryable;
  }
}

/** Keeps messages in memory. Same idempotency key twice returns the first id and stores one message. */
export class MockSender implements EmailSender {
  name = "mock";
  real = false;
  sent: EmailMessage[] = [];
  private byKey = new Map<string, string>();
  failNext = 0;
  async send(m: EmailMessage): Promise<SendResult> {
    if (this.failNext > 0) {
      this.failNext--;
      throw new EmailSendError("mock failure", true);
    }
    const seen = this.byKey.get(m.idempotencyKey);
    if (seen) return { id: seen, provider: this.name };
    const id = `mock_${this.sent.length + 1}`;
    this.sent.push(structuredClone(m));
    this.byKey.set(m.idempotencyKey, id);
    return { id, provider: this.name };
  }
}

const TAG_RE = /[^A-Za-z0-9_-]/g;

export class ResendSender implements EmailSender {
  name = "resend";
  real = true;
  private apiKey: string;
  private fetchFn: FetchLike;
  constructor(apiKey: string, fetchFn: FetchLike = fetch) {
    if (!apiKey) throw new Error("RESEND_API_KEY missing");
    this.apiKey = apiKey;
    this.fetchFn = fetchFn;
  }
  async send(m: EmailMessage): Promise<SendResult> {
    const res = await this.fetchFn("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": m.idempotencyKey,
      },
      body: JSON.stringify({
        from: m.from, to: [m.to], subject: m.subject, text: m.text, html: m.html, headers: m.headers,
        tags: Object.entries(m.tags).map(([name, value]) => ({ name: name.replace(TAG_RE, "_"), value: String(value).replace(TAG_RE, "_") })),
      }),
    });
    if (!res.ok) {
      const retryable = res.status === 429 || res.status >= 500;
      throw new EmailSendError(`resend ${res.status}`, retryable);
    }
    const data = await res.json().catch(() => ({}));
    if (!data?.id) throw new EmailSendError("resend: no id", true);
    return { id: String(data.id), provider: this.name };
  }
}

// ---- AWS SigV4 (only what SESv2 SendEmail needs)
const enc = new TextEncoder();
async function sha256HexBytes(data: string): Promise<string> {
  const b = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(data)));
  return Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join("");
}
async function hmacRaw(key: Uint8Array, data: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", key as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(data)));
}
const hex = (b: Uint8Array) => Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join("");

export interface AwsCreds {
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

/** Signs a JSON POST for service "ses" (SigV4). Exported for the unit test. */
export async function sigv4Headers(c: AwsCreds, host: string, path: string, body: string, now = new Date()) {
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const day = amzDate.slice(0, 8);
  const payloadHash = await sha256HexBytes(body);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  if (c.sessionToken) headers["x-amz-security-token"] = c.sessionToken;
  const names = Object.keys(headers).sort();
  const canonical = ["POST", path, "", ...names.map((n) => `${n}:${headers[n]}`), "", names.join(";"), payloadHash].join("\n");
  const scope = `${day}/${c.region}/ses/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256HexBytes(canonical)].join("\n");
  let key = await hmacRaw(enc.encode(`AWS4${c.secretAccessKey}`), day);
  key = await hmacRaw(key, c.region);
  key = await hmacRaw(key, "ses");
  key = await hmacRaw(key, "aws4_request");
  const signature = hex(await hmacRaw(key, toSign));
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${c.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`;
  delete headers.host; // fetch sets it
  return headers;
}

export class SesSender implements EmailSender {
  name = "ses";
  real = true;
  private creds: AwsCreds;
  private fetchFn: FetchLike;
  constructor(creds: AwsCreds, fetchFn: FetchLike = fetch) {
    if (!creds.region || !creds.accessKeyId || !creds.secretAccessKey) throw new Error("AWS credentials missing");
    this.creds = creds;
    this.fetchFn = fetchFn;
  }
  async send(m: EmailMessage): Promise<SendResult> {
    const host = `email.${this.creds.region}.amazonaws.com`;
    const path = "/v2/email/outbound-emails";
    const body = JSON.stringify({
      FromEmailAddress: m.from,
      Destination: { ToAddresses: [m.to] },
      Content: {
        Simple: {
          Subject: { Data: m.subject, Charset: "UTF-8" },
          Body: { Text: { Data: m.text, Charset: "UTF-8" }, Html: { Data: m.html, Charset: "UTF-8" } },
          Headers: Object.entries(m.headers).map(([Name, Value]) => ({ Name, Value })),
        },
      },
      EmailTags: Object.entries(m.tags).map(([Name, Value]) => ({ Name: Name.replace(TAG_RE, "_"), Value: String(Value).replace(TAG_RE, "_") })),
    });
    const res = await this.fetchFn(`https://${host}${path}`, { method: "POST", headers: await sigv4Headers(this.creds, host, path, body), body });
    if (!res.ok) throw new EmailSendError(`ses ${res.status}`, res.status === 429 || res.status >= 500);
    const data = await res.json().catch(() => ({}));
    if (!data?.MessageId) throw new EmailSendError("ses: no MessageId", true);
    return { id: String(data.MessageId), provider: this.name };
  }
}

/** Real sender for allowlisted addresses only; every other message goes to the mock (never sent). */
export class AllowlistSender implements EmailSender {
  name: string;
  real = true;
  private inner: EmailSender;
  private allow: Set<string>;
  readonly mock: MockSender;
  constructor(inner: EmailSender, allow: Set<string>, mock: MockSender = new MockSender()) {
    this.inner = inner;
    this.allow = allow;
    this.mock = mock;
    this.name = `${inner.name}+allowlist`;
  }
  async send(m: EmailMessage): Promise<SendResult> {
    return this.allow.has(m.to.trim().toLowerCase()) ? await this.inner.send(m) : await this.mock.send(m);
  }
}

export type Env = Record<string, string | undefined>;

export function senderFromEnv(env: Env, fetchFn: FetchLike = fetch): EmailSender {
  const provider = (env.EMAIL_PROVIDER ?? "mock").trim().toLowerCase();
  let real: EmailSender;
  if (provider === "resend") real = new ResendSender(env.RESEND_API_KEY ?? "", fetchFn);
  else if (provider === "ses") {
    real = new SesSender({
      region: env.AWS_REGION ?? "", accessKeyId: env.AWS_ACCESS_KEY_ID ?? "",
      secretAccessKey: env.AWS_SECRET_ACCESS_KEY ?? "", sessionToken: env.AWS_SESSION_TOKEN || undefined,
    }, fetchFn);
  } else if (provider === "mock" || provider === "") return new MockSender();
  else throw new Error(`unknown EMAIL_PROVIDER ${provider}`);

  const allow = new Set((env.EMAIL_ALLOWLIST ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));
  if (allow.size) return new AllowlistSender(real, allow);
  if ((env.SHOPERKS_ENV ?? "").trim() === "staging") return new MockSender();
  return real;
}
