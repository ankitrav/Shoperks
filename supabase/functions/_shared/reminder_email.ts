// Expiry reminder email (SCOPE_U2 5.2, docs/v2/compliance/BUYER_CONSENT_TEXTS.md section 2). Plain English,
// text and minimal HTML, no host store name, no other offers. One-click unsubscribe headers (RFC 8058).

import type { EmailMessage } from "./email.ts";

export const COMPANY = {
  sender: "Shoperks Rewards",
  legalName: "SHOPERKS PRIVATE LIMITED",
  cin: "U62011DL2025PTC451768",
  city: "New Delhi 110019, India",
  contact: "shoperks.tech@gmail.com",
};

/** Used only with the mock sender. A real provider is never used without EMAIL_POSTAL_ADDRESS (LEGAL_REVIEW D6). */
export const ADDRESS_PENDING = "registered address to be added";

export interface ReminderInput {
  outboxId: number | string;
  to: string;
  from: string;
  brand: string;
  title: string;
  code: string;
  expiresAt: Date;
  now?: Date;
  shopUrl: string | null;
  linkMode: "auto" | "copy";
  unsubscribePageUrl: string;     // human page: https://www.shoperks.in/unsubscribe.html?t=...
  unsubscribeOneClickUrl: string; // RFC 8058 POST target: {api}/unsubscribe?t=...
  postalAddress: string | null;
}

/**
 * The date in words. Formatted in UTC-12 (the earliest calendar date anywhere), so "Use by" is never later than
 * the real expiry for any buyer, wherever they are; at worst it reads one day early.
 */
export function useByDate(d: Date): string {
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Etc/GMT+12" }).format(d);
}

export function daysLeft(expiresAt: Date, now: Date): number {
  return Math.max(0, Math.floor((expiresAt.getTime() - now.getTime()) / 86_400_000));
}

const daysText = (n: number) => (n === 1 ? "1 day left" : n === 0 ? "less than a day left" : `${n} days left`);

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

export function buildReminderEmail(i: ReminderInput): EmailMessage {
  const now = i.now ?? new Date();
  const date = useByDate(i.expiresAt);
  const left = daysText(daysLeft(i.expiresAt, now));
  const address = (i.postalAddress ?? "").trim() || ADDRESS_PENDING;
  const footer = `${COMPANY.sender}, ${COMPANY.legalName} (CIN ${COMPANY.cin}), ${address}, ${COMPANY.city}.`;
  const linkLine = i.shopUrl
    ? (i.linkMode === "auto"
      ? `Shop at ${i.brand} (your code is added for you): ${i.shopUrl}`
      : `Shop at ${i.brand}: ${i.shopUrl}\nPaste the code at checkout.`)
    : `Paste the code at checkout on the ${i.brand} website.`;

  const text = [
    "Hi,",
    "",
    `Your ${i.brand} coupon is still waiting for you.`,
    "",
    i.title,
    `Code: ${i.code}`,
    `Use by ${date} (${left})`,
    "",
    linkLine,
    "",
    "You asked for one reminder when you claimed this coupon on the Shoperks rewards page. This is the only one.",
    `Unsubscribe: ${i.unsubscribePageUrl}`,
    "",
    footer,
    `Questions or data requests: ${COMPANY.contact}`,
  ].join("\n");

  const btn = i.shopUrl
    ? `<p style="margin:20px 0"><a href="${esc(i.shopUrl)}" style="background:#16a34a;color:#ffffff;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:bold">Shop at ${esc(i.brand)}</a></p>` +
      `<p style="color:#6b7280;font-size:13px">${i.linkMode === "auto" ? "Your code is added for you. If it is not, paste it at checkout." : "Paste the code at checkout."}</p>`
    : `<p style="color:#6b7280;font-size:13px">Paste the code at checkout on the ${esc(i.brand)} website.</p>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(i.brand)} coupon reminder</title></head>` +
    `<body style="font-family:Arial,Helvetica,sans-serif;color:#111827;line-height:1.5;max-width:520px;margin:0 auto;padding:16px">` +
    `<p>Hi,</p><p>Your ${esc(i.brand)} coupon is still waiting for you.</p>` +
    `<p style="font-weight:bold;margin-bottom:4px">${esc(i.title)}</p>` +
    `<p style="font-size:20px;font-weight:bold;letter-spacing:2px;border:2px dashed #16a34a;padding:10px;text-align:center">${esc(i.code)}</p>` +
    `<p>Use by <strong>${esc(date)}</strong> (${esc(left)})</p>${btn}` +
    `<hr style="border:0;border-top:1px solid #e5e7eb;margin:24px 0">` +
    `<p style="color:#6b7280;font-size:12px">You asked for one reminder when you claimed this coupon on the Shoperks rewards page. This is the only one. ` +
    `<a href="${esc(i.unsubscribePageUrl)}" style="color:#6b7280">Unsubscribe</a></p>` +
    `<p style="color:#6b7280;font-size:12px">${esc(footer)}<br>Questions or data requests: ${esc(COMPANY.contact)}</p>` +
    `</body></html>`;

  return {
    to: i.to,
    from: i.from,
    subject: `Your ${i.brand} coupon expires on ${date}`,
    text,
    html,
    headers: {
      "List-Unsubscribe": `<${i.unsubscribeOneClickUrl}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
    tags: { kind: "expiry_reminder", outbox: String(i.outboxId) },
    idempotencyKey: `rem:${i.outboxId}`,
  };
}
