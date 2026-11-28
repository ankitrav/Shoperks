// Discount-depth guidance for the advertiser offer form (SCOPE_U2 4.3). Pure module, no I/O.
// Rows come from fn_discount_guidance(categories) (migration 019): static PUBLIC benchmarks the founder
// typed in, each with a source link and date. Nothing here is computed from Shoperks, Shopify or merchant
// data (API Terms 2.3.24 and 6.2.8). WP8 serves it at GET /api/admin/advertiser/guidance.

export interface GuidanceRow {
  category: string | null;
  unit: "percent" | "amount_inr";
  typicalMin: number;
  typicalMax: number;
  sourceName: string;
  sourceUrl: string;
  asOf: string;
  note: string;
}

export const GUIDANCE_LABEL = "Guidance from public sources, not from Shoperks or store data";
export const GUIDANCE_GENERIC_TEXT =
  "Most first-order offers are a clear percentage off or a round amount off. Make sure the minimum spend fits a normal order in your store.";
export const MIN_SPEND_WARNING =
  "Buyers from other stores often spend less than your regulars. A high minimum hides your offer from many of them";

/** Response body of GET /api/admin/advertiser/guidance. Rows without an https source are dropped. */
export function guidanceResponse(rows: unknown): { label: string; rows: GuidanceRow[]; genericText: string } {
  const list = (Array.isArray(rows) ? rows : []) as GuidanceRow[];
  return {
    label: GUIDANCE_LABEL,
    rows: list.filter((r) => r && /^https:\/\//.test(String(r.sourceUrl ?? "")) && String(r.sourceName ?? "").length >= 3 && r.asOf)
      .map((r) => ({ ...r, typicalMin: Number(r.typicalMin), typicalMax: Number(r.typicalMax) })),
    genericText: GUIDANCE_GENERIC_TEXT,
  };
}

const inr = (n: number) => `INR ${Math.round(n).toLocaleString("en-IN")}`;

/** Pure arithmetic shown next to the value field: "On a INR 1,000 order this is INR 150 off." */
export function discountExample(type: "percentage" | "fixed_amount", value: number, orderAmount = 1000): string {
  const off = type === "percentage" ? (orderAmount * value) / 100 : Math.min(value, orderAmount);
  return `On a ${inr(orderAmount)} order this is ${inr(off)} off.`;
}

/** Warnings (never errors): percentage below 5% or above 50%; any minimum spend. */
export function discountWarnings(type: "percentage" | "fixed_amount", value: number, redeemMinSubtotal: number): string[] {
  const out: string[] = [];
  if (type === "percentage" && value < 5) out.push("Offers below 5% off rarely get claimed.");
  if (type === "percentage" && value > 50) out.push("More than 50% off is unusual. Check the value.");
  if (Number(redeemMinSubtotal) > 0) out.push(MIN_SPEND_WARNING);
  return out;
}
