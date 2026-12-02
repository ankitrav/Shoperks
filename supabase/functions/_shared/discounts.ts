// Shopify discount calls for unique-code cohorts (WP9, SCOPE_U2 3.4, SCOPE 7.3). GraphQL Admin API 2026-10.
// Shapes checked on shopify.dev (2026-10, "latest") on 2026-11-28:
//   discountCodeBasicCreate(basicCodeDiscount: DiscountCodeBasicInput!) -> { codeDiscountNode { id }, userErrors }
//     https://shopify.dev/docs/api/admin-graphql/latest/mutations/discountCodeBasicCreate
//     input: https://shopify.dev/docs/api/admin-graphql/latest/input-objects/DiscountCodeBasicInput
//     (customerSelection is deprecated: "Use context instead"; context.all = DiscountBuyerSelection ALL)
//   discountRedeemCodeBulkAdd(discountId: ID!, codes: [DiscountRedeemCodeInput!]!) -> { bulkCreation { id }, userErrors }
//     "Maximum: 250 codes", asynchronous; https://shopify.dev/docs/api/admin-graphql/latest/mutations/discountRedeemCodeBulkAdd
//   discountRedeemCodeBulkCreation(id: ID!) { done codesCount importedCount failedCount
//     codes(first, after) { nodes { code discountRedeemCode { id code } errors { code field message } } } }
//     https://shopify.dev/docs/api/admin-graphql/latest/queries/discountRedeemCodeBulkCreation
//   discountCodeRedeemCodeBulkDelete(discountId: ID!, ids: [ID!]) -> { job { id done }, userErrors }
//     (one of ids / search / savedSearchId); https://shopify.dev/docs/api/admin-graphql/latest/mutations/discountCodeRedeemCodeBulkDelete
//     We always pass ids: search "times_used:0" would also delete codes already given to buyers and not used yet.
//   codeDiscountNodeByCode(code: String!) -> DiscountCodeNode (read_discounts, implied by write_discounts)
//     https://shopify.dev/docs/api/admin-graphql/latest/queries/codeDiscountNodeByCode
//   DiscountCodeBasic.codes(first, after, query) -> DiscountRedeemCodeConnection { nodes { id code } }
//     https://shopify.dev/docs/api/admin-graphql/latest/objects/DiscountCodeBasic
// All need write_discounts (the optional scope the advertiser grants in WP8).

import { type ShopifyClient, userErrorsOf } from "./shopify.ts";

export const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const BULK_MAX = 250;
const CODE_RE = /^([A-Z0-9]{2,6}-)?SP[0-9A-HJKMNP-TV-Z]{8}$/;

/** SCOPE decision: optional 2..6 char advertiser prefix + "-" + "SP" + 8 Crockford base32 chars (40 random bits). */
export function generateCode(prefix?: string | null, random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  const bytes = random(8);
  let s = "SP";
  for (let i = 0; i < 8; i++) s += CROCKFORD[bytes[i] & 31];   // 256 is a multiple of 32: uniform
  const p = (prefix ?? "").toUpperCase();
  return /^[A-Z0-9]{2,6}$/.test(p) ? `${p}-${s}` : s;
}

export function isShoperksCode(code: string): boolean {
  return CODE_RE.test(code.toUpperCase());
}

export function generateCodes(n: number, prefix?: string | null, random?: (n: number) => Uint8Array): string[] {
  const out = new Set<string>();
  while (out.size < n) out.add(generateCode(prefix, random));
  return [...out];
}

export interface CohortDeal {
  cohort_no: number;
  code_expires_at: string | Date;
  title: string;
  version: number;
  discount_type: string | null;
  discount_value: number | string | null;
  redeem_min_subtotal: number | string | null;
  combines_with: Record<string, unknown> | null;
}

function money(v: number | string | null | undefined): string {
  return Number(v ?? 0).toFixed(2);
}

/** DiscountCodeBasicInput for one cohort (SCOPE_U2 3.4). */
export function cohortDiscountInput(d: CohortDeal, code: string, startsAt: string): Record<string, unknown> {
  const value = Number(d.discount_value ?? 0);
  if (!(value > 0)) throw new Error("deal has no discount value");
  if (d.discount_type !== "percentage" && d.discount_type !== "fixed_amount") throw new Error("deal has no discount type");
  if (d.discount_type === "percentage" && value > 100) throw new Error("percentage above 100");
  const cw = d.combines_with ?? {};
  const input: Record<string, unknown> = {
    title: `Shoperks: ${d.title} v${d.version} w${d.cohort_no}`.slice(0, 255),
    code,
    startsAt,
    endsAt: new Date(d.code_expires_at).toISOString(),
    usageLimit: 1,
    appliesOncePerCustomer: true,
    context: { all: "ALL" },
    customerGets: {
      value: d.discount_type === "percentage"
        ? { percentage: Math.round(value * 100) / 10000 }          // 15 -> 0.15
        : { discountAmount: { amount: money(value), appliesOnEachItem: false } },
      items: { all: true },
    },
    combinesWith: {
      orderDiscounts: cw.orderDiscounts === true,
      productDiscounts: cw.productDiscounts === true,
      shippingDiscounts: cw.shippingDiscounts === true,
    },
  };
  if (Number(d.redeem_min_subtotal ?? 0) > 0) {
    input.minimumRequirement = { subtotal: { greaterThanOrEqualToSubtotal: money(d.redeem_min_subtotal) } };
  }
  return input;
}

export const DISCOUNT_CREATE = `mutation ShoperksCohortDiscount($input: DiscountCodeBasicInput!) {
  discountCodeBasicCreate(basicCodeDiscount: $input) {
    codeDiscountNode { id codeDiscount { ... on DiscountCodeBasic { codes(first: 1) { nodes { id code } } } } }
    userErrors { field code message }
  }
}`;

export const DISCOUNT_BY_CODE = `query ShoperksDiscountByCode($code: String!) {
  codeDiscountNodeByCode(code: $code) {
    id codeDiscount { ... on DiscountCodeBasic { codes(first: 1, query: $code) { nodes { id code } } } }
  }
}`;

export const BULK_ADD = `mutation ShoperksBulkAdd($discountId: ID!, $codes: [DiscountRedeemCodeInput!]!) {
  discountRedeemCodeBulkAdd(discountId: $discountId, codes: $codes) {
    bulkCreation { id }
    userErrors { field code message }
  }
}`;

export const BULK_STATUS = `query ShoperksBulkStatus($id: ID!, $after: String) {
  discountRedeemCodeBulkCreation(id: $id) {
    id done codesCount importedCount failedCount
    codes(first: 100, after: $after) {
      nodes { code discountRedeemCode { id code } errors { code field message } }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

export const BULK_DELETE = `mutation ShoperksBulkDelete($discountId: ID!, $ids: [ID!]) {
  discountCodeRedeemCodeBulkDelete(discountId: $discountId, ids: $ids) {
    job { id done }
    userErrors { field code message }
  }
}`;

export const DISCOUNT_CODES = `query ShoperksDiscountCodes($id: ID!, $after: String) {
  codeDiscountNode(id: $id) {
    codeDiscount { ... on DiscountCodeBasic {
      codes(first: 100, after: $after) { nodes { id code } pageInfo { hasNextPage endCursor } }
    } }
  }
}`;

// Estimated costs (points); the client waits for the bucket accordingly.
const COST = { create: 20, byCode: 10, bulkAdd: 20, status: 120, del: 20, list: 110 };

export interface CreatedDiscount { discountGid: string; initialCodeGid: string | null }

/** Creates the cohort's code discount. On an unknown outcome the caller retries with findDiscountByCode. */
export async function createCohortDiscount(c: ShopifyClient, input: Record<string, unknown>): Promise<CreatedDiscount> {
  const d = await c.request(DISCOUNT_CREATE, { input }, { estimatedCost: COST.create, idempotent: false });
  const p = d?.discountCodeBasicCreate;
  const err = userErrorsOf(p);
  if (err) throw err;
  const node = p?.codeDiscountNode;
  if (!node?.id) throw new Error("discount create returned no node");
  return { discountGid: node.id, initialCodeGid: node.codeDiscount?.codes?.nodes?.[0]?.id ?? null };
}

/** The discount that owns `code` on this shop, or null (idempotent recovery of a lost create answer). */
export async function findDiscountByCode(c: ShopifyClient, code: string): Promise<CreatedDiscount | null> {
  const d = await c.request(DISCOUNT_BY_CODE, { code }, { estimatedCost: COST.byCode });
  const node = d?.codeDiscountNodeByCode;
  if (!node?.id) return null;
  const n = (node.codeDiscount?.codes?.nodes ?? []).find((x: { code: string }) => x.code?.toUpperCase() === code.toUpperCase());
  return { discountGid: node.id, initialCodeGid: n?.id ?? null };
}

export async function bulkAddCodes(c: ShopifyClient, discountGid: string, codes: string[]): Promise<string> {
  if (!codes.length || codes.length > BULK_MAX) throw new Error(`bulk add takes 1..${BULK_MAX} codes`);
  const d = await c.request(BULK_ADD, { discountId: discountGid, codes: codes.map((code) => ({ code })) },
    { estimatedCost: COST.bulkAdd, idempotent: false });
  const p = d?.discountRedeemCodeBulkAdd;
  const err = userErrorsOf(p);
  if (err) throw err;
  if (!p?.bulkCreation?.id) throw new Error("bulk add returned no bulkCreation");
  return p.bulkCreation.id;
}

export interface CodeResult { code: string; gid: string | null; error: string | null }
export interface BulkStatus { done: boolean; results: CodeResult[]; importedCount: number; failedCount: number }

/** Polls a bulk creation; when done, pages through every code result. */
export async function pollBulkCreation(c: ShopifyClient, bulkGid: string, maxPages = 5): Promise<BulkStatus> {
  const results: CodeResult[] = [];
  let after: string | null = null;
  let first = true;
  let done = false, importedCount = 0, failedCount = 0;
  for (let page = 0; page < maxPages; page++) {
    const d = await c.request(BULK_STATUS, { id: bulkGid, after }, { estimatedCost: COST.status });
    const b = d?.discountRedeemCodeBulkCreation;
    if (!b) throw new Error("bulk creation not found");
    if (first) {
      done = b.done === true; importedCount = Number(b.importedCount ?? 0); failedCount = Number(b.failedCount ?? 0);
      first = false;
      if (!done) return { done, results: [], importedCount, failedCount };
    }
    for (const n of b.codes?.nodes ?? []) {
      const code = String(n.discountRedeemCode?.code ?? n.code ?? "");
      if (!code) continue;
      const errs = (n.errors ?? []) as { message?: string }[];
      results.push({ code, gid: n.discountRedeemCode?.id ?? null, error: errs.length ? errs.map((e) => e.message).join("; ") : (n.discountRedeemCode ? null : "not created") });
    }
    if (!b.codes?.pageInfo?.hasNextPage) break;
    after = b.codes.pageInfo.endCursor;
  }
  return { done, results, importedCount, failedCount };
}

/** Deletes redeem codes by id (never by search). Returns the job id. */
export async function deleteRedeemCodes(c: ShopifyClient, discountGid: string, ids: string[]): Promise<string | null> {
  if (!ids.length) return null;
  const d = await c.request(BULK_DELETE, { discountId: discountGid, ids }, { estimatedCost: COST.del, idempotent: true });
  const p = d?.discountCodeRedeemCodeBulkDelete;
  const err = userErrorsOf(p);
  if (err) throw err;
  return p?.job?.id ?? null;
}

/** All codes of a discount (recovery: ids of codes whose bulk-add answer was lost). */
export async function listDiscountCodes(c: ShopifyClient, discountGid: string, maxPages = 50): Promise<{ code: string; gid: string }[]> {
  const out: { code: string; gid: string }[] = [];
  let after: string | null = null;
  for (let page = 0; page < maxPages; page++) {
    const d = await c.request(DISCOUNT_CODES, { id: discountGid, after }, { estimatedCost: COST.list });
    const conn = d?.codeDiscountNode?.codeDiscount?.codes;
    for (const n of conn?.nodes ?? []) out.push({ code: String(n.code), gid: String(n.id) });
    if (!conn?.pageInfo?.hasNextPage) break;
    after = conn.pageInfo.endCursor;
  }
  return out;
}
