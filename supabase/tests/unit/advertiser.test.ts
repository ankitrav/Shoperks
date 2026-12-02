// WP8 unit tests (no DB): request validators of the advertiser admin endpoints, guidance arithmetic, and the
// legal texts the admin SPA shows word for word (their hash must equal the lock file, so the version the SPA
// sends really names the words the merchant saw).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  exampleSaving, GUIDANCE_GENERIC, GUIDANCE_LABEL, OFFER_DEFAULTS, validateBrand, validateEnable, validateOffer,
} from "../../functions/admin/advertiser.ts";
import { hashText } from "../../../scripts/consent-hash.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const NOW = Date.parse("2026-11-28T10:00:00Z");
const day = (n: number) => new Date(NOW + n * 86_400_000).toISOString();
const base = { title: "15% off at Pahadi", discountType: "percentage", discountValue: 15, endsAt: day(30) };

test("validateEnable: terms required, learning optional, versions must look like versions", () => {
  assert.deepEqual(validateEnable({ acceptTerms: { version: "2026-12-01" } }), { terms: "2026-12-01", learning: null });
  assert.deepEqual(validateEnable({ acceptTerms: { version: "2026-12-01" }, learningConsent: null }), { terms: "2026-12-01", learning: null });
  assert.deepEqual(validateEnable({ acceptTerms: { version: "2026-12-01.2" }, learningConsent: { version: "2026-12-01" } }),
    { terms: "2026-12-01.2", learning: "2026-12-01" });
  assert.deepEqual(validateEnable({}), { error: "terms_required" });
  assert.deepEqual(validateEnable({ acceptTerms: true }), { error: "terms_required" });
  assert.deepEqual(validateEnable({ acceptTerms: { version: "latest" } }), { error: "unknown_version" });
  assert.deepEqual(validateEnable({ acceptTerms: { version: "2026-12-01" }, learningConsent: true }), { error: "unknown_version" });
  assert.deepEqual(validateEnable({ acceptTerms: { version: "2026-12-01" }, learningConsent: { version: "x" } }), { error: "unknown_version" });
});

test("validateOffer create: defaults are 21 validity days, lift test on, no minimum, 200 coupons", () => {
  const r = validateOffer(base, true, NOW);
  assert.ok("offer" in r);
  assert.equal(r.offer.validityDays, 21);
  assert.equal(r.offer.liftTest, true);
  assert.equal(r.offer.redeemMinSubtotal, 0);
  assert.equal(r.offer.maxClaims, 200);
  assert.deepEqual(OFFER_DEFAULTS, { validityDays: 21, liftTest: true, redeemMinSubtotal: 0, showMinHostOrder: 0, maxClaims: 200 });
  const off = validateOffer({ ...base, liftTest: false }, true, NOW);
  assert.ok("offer" in off && off.offer.liftTest === false, "the advertiser can untick the lift test");
});

test("validateOffer: every field's limits", () => {
  const bad: [Record<string, unknown>, string][] = [
    [{ ...base, startsAt: day(1) }, "invalid_field"],
    [{ ...base, validTill: day(40) }, "invalid_field"],
    [{ ...base, title: "  ab  " }, "invalid_title"],
    [{ ...base, title: "a\u0000bc" }, "invalid_title"],
    [{ ...base, description: "x".repeat(201) }, "invalid_description"],
    [{ ...base, image: "http://x.example/a.png" }, "invalid_image"],
    [{ ...base, discountType: "bogo" }, "invalid_discount_type"],
    [{ ...base, discountValue: 0.5 }, "invalid_discount_value"],
    [{ ...base, discountValue: 91 }, "invalid_discount_value"],
    [{ ...base, discountValue: 10.555 }, "invalid_discount_value"],
    [{ ...base, discountValue: "10" }, "invalid_discount_value"],
    [{ ...base, discountType: "fixed_amount", discountValue: 1_000_001 }, "invalid_discount_value"],
    [{ ...base, redeemMinSubtotal: -1 }, "invalid_min_subtotal"],
    [{ ...base, showMinHostOrder: 1.5 }, "invalid_min_host_order"],
    [{ ...base, endsAt: day(1) }, "invalid_ends_at"],
    [{ ...base, endsAt: day(367) }, "invalid_ends_at"],
    [{ ...base, endsAt: "next week" }, "invalid_ends_at"],
    [{ ...base, validityDays: 13 }, "invalid_validity_days"],
    [{ ...base, validityDays: 31 }, "invalid_validity_days"],
    [{ ...base, validityDays: 20.5 }, "invalid_validity_days"],
    [{ ...base, maxClaims: 100_001 }, "invalid_max_claims"],
    [{ ...base, codePrefix: "A" }, "invalid_code_prefix"],
    [{ ...base, codePrefix: "AB-C" }, "invalid_code_prefix"],
    [{ ...base, combinesWith: { orderDiscounts: true, productDiscounts: false, shippingDiscounts: "y" } }, "invalid_combines_with"],
    [{ ...base, combinesWith: { orderDiscounts: true, productDiscounts: false, shippingDiscounts: true, x: true } }, "invalid_combines_with"],
    [{ ...base, liftTest: 1 }, "invalid_lift_test"],
    [{ title: "Hello", discountType: "percentage", discountValue: 10 }, "missing_endsAt"],
  ];
  for (const [b, code] of bad) assert.deepEqual(validateOffer(b, true, NOW), { error: code }, JSON.stringify(b));
});

test("validateOffer: normalises (trim, prefix upper case, date-only end date at end of day UTC), patch needs a field", () => {
  const r = validateOffer({ ...base, title: "  15%   off  ", codePrefix: "glow", endsAt: "2026-12-31", validityDays: 14 }, true, NOW);
  assert.ok("offer" in r);
  assert.equal(r.offer.title, "15% off");
  assert.equal(r.offer.codePrefix, "GLOW");
  assert.equal(r.offer.endsAt, "2026-12-31T23:59:59.000Z");
  assert.equal(r.offer.validityDays, 14);
  assert.deepEqual(validateOffer({}, false, NOW), { error: "invalid_body" });
  assert.deepEqual(validateOffer({ codePrefix: null }, false, NOW), { offer: { codePrefix: "" } });
  const p = validateOffer({ discountValue: 95 }, false, NOW);
  assert.ok("offer" in p, "patch without a type is range-checked in SQL against the stored type");
  assert.deepEqual(validateOffer({ discountType: "percentage", discountValue: 95 }, false, NOW), { error: "invalid_discount_value" });
  assert.ok("offer" in validateOffer({ discountType: "fixed_amount", discountValue: 300 }, false, NOW));
});

test("validateBrand: fields, https only, 1 to 3 known-looking category codes, unknown keys refused", () => {
  const ok = validateBrand({ name: " Pahadi  Threads ", website: "https://pahadi.example/shop", categories: ["fashion_apparel", "fashion_apparel"],
    supportEmail: "help@pahadi.example", logo: "", tagline: null, discountLinkForceCopy: false }, true);
  assert.deepEqual(ok, { patch: { name: "Pahadi Threads", website: "https://pahadi.example/shop", categories: ["fashion_apparel"],
    supportEmail: "help@pahadi.example", logo: "", tagline: "", discountLinkForceCopy: false } });
  const bad: [Record<string, unknown>, string][] = [
    [{ name: "X" }, "invalid_name"],
    [{ name: "x".repeat(61) }, "invalid_name"],
    [{ website: "https://user:pw@pahadi.example" }, "invalid_website"],
    [{ website: "https://localhost" }, "invalid_website"],
    [{ website: "ftp://pahadi.example" }, "invalid_website"],
    [{ logo: "data:image/png;base64,AAAA" }, "invalid_logo"],
    [{ supportEmail: "a b@c.d" }, "invalid_support_email"],
    [{ categories: "pets" }, "invalid_categories"],
    [{ categories: ["Pets"] }, "invalid_categories"],
    [{ categories: ["pets", "gifts", "toys_games", "baby_kids"] }, "invalid_categories"],
    [{ discountLinkForceCopy: "true" }, "invalid_discount_link_force_copy"],
    [{ reviewStatus: "approved" }, "invalid_field"],
    [{ shopId: 1 }, "invalid_field"],
  ];
  for (const [b, code] of bad) assert.deepEqual(validateBrand(b, false), { error: code }, JSON.stringify(b));
  assert.deepEqual(validateBrand({ name: "Pahadi" }, true), { error: "brand_incomplete" });
});

test("guidance: fixed label and generic text from SCOPE_U2 4.3; example saving is plain arithmetic", () => {
  assert.equal(GUIDANCE_LABEL, "Guidance from public sources, not from Shoperks or store data");
  assert.equal(GUIDANCE_GENERIC, "Most first-order offers are a clear percentage off or a round amount off. Make sure the minimum spend fits a normal order in your store.");
  assert.equal(exampleSaving("percentage", 15), 150);
  assert.equal(exampleSaving("fixed_amount", 300), 300);
  assert.equal(exampleSaving("fixed_amount", 3000), 1000, "never more than the order");
  assert.equal(exampleSaving("percentage", 12.5, 999), 124.88);
});

test("admin SPA legal texts: shown word for word, hash equals the lock entry of the same version", () => {
  const lock = JSON.parse(readFileSync(join(ROOT, "docs/v2/compliance/legal-docs.lock.json"), "utf8"));
  const src = readFileSync(join(ROOT, "admin-app/src/lib/legal.ts"), "utf8");
  const m = /LEARNING_CONSENT\s*=\s*\{\s*version:\s*'([^']+)',\s*text:\s*"([^"]+)"/.exec(src);
  assert.ok(m, "LEARNING_CONSENT in admin-app/src/lib/legal.ts");
  const entry = lock.docs.find((d: { doc: string; version: string }) => d.doc === "advertiser_learning_consent" && d.version === m![1]);
  assert.ok(entry, `lock has advertiser_learning_consent@${m![1]}`);
  assert.equal(hashText(m![2]), entry.sha256);
});

test("no em dash in any WP8 source file", () => {
  const files = [
    join(ROOT, "supabase/functions/admin/advertiser.ts"),
    join(ROOT, "supabase/migrations/20261128000014_u2_advertiser_terms.sql"),
    ...readdirSync(join(ROOT, "admin-app/src/api/advertiser")).map((f) => join(ROOT, "admin-app/src/api/advertiser", f)),
    ...["MyOffers.tsx", "OfferForm.tsx", "BrandForm.tsx"].map((f) => join(ROOT, "admin-app/src/screens", f)),
    ...["TermsCard.tsx", "LearningCard.tsx", "TurnOnPublish.tsx"].map((f) => join(ROOT, "admin-app/src/ui", f)),
    join(ROOT, "admin-app/src/lib/legal.ts"),
  ];
  for (const f of files) assert.ok(!readFileSync(f, "utf8").includes(String.fromCharCode(0x2014)), f);
});
