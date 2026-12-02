// Fake Shopify GraphQL Admin API for WP9/WP10 tests. Answers by operation name with the RECORDED response shapes in
// supabase/tests/fixtures/shopify/*.json (ids, codes and amounts filled in per request). Never calls Shopify.
//
// Models what the tests need: one shop's code discounts and their redeem codes (unique per shop, case-insensitive),
// async bulk creations (done after `bulkDelayPolls` polls), bulk deletes, orders, a leaky cost bucket
// (maximumAvailable / restoreRate on a fake clock: an over-budget request gets the THROTTLED fixture), and injected
// failures (network error, HTTP 5xx, lost answer = done on the "server" but the client sees a network error).

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const FIX = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "shopify");
// deno-lint-ignore no-explicit-any
export function fixture(name: string): any {
  return JSON.parse(readFileSync(join(FIX, `${name}.json`), "utf8"));
}

type Failure = "network" | "http500" | "lost" | "throttle" | "userError";

export interface FakeDiscount {
  gid: string;
  input: Record<string, unknown>;
  codes: Map<string, string>;        // CODE -> DiscountRedeemCode gid
  deleted: Set<string>;              // deleted code gids
}

export interface FakeOrder {
  id: string;
  createdAt: string;
  updatedAt: string;
  financial: string;
  cancelledAt: string | null;
  total: string;
  currency: string;
  discountCodes: string[];
  refunds: { id: string; amount: string; createdAt: string }[];
}

export class FakeAdmin {
  shop: string;
  token: string;
  clock = 1_700_000_000_000;
  bucket = { max: 1000, available: 1000, rate: 50, at: 1_700_000_000_000 };
  costs: Record<string, number> = {
    ShoperksCohortDiscount: 10, ShoperksDiscountByCode: 4, ShoperksBulkAdd: 10, ShoperksBulkStatus: 105,
    ShoperksBulkDelete: 10, ShoperksDiscountCodes: 102, ShoperksOrderCheck: 3, ShoperksReconcile: 352,
  };
  discounts = new Map<string, FakeDiscount>();
  bulks = new Map<string, { discountGid: string; results: { code: string; gid: string | null; error: string | null }[]; polls: number }>();
  deletes: { discountGid: string; ids: string[] }[] = [];
  orders = new Map<string, FakeOrder>();
  bulkDelayPolls = 0;
  calls: { op: string; variables: Record<string, unknown> }[] = [];
  throttledAnswers = 0;
  failures: { op: string; kind: Failure }[] = [];
  latencyMs = 0;
  private seq = 1000;

  constructor(shop: string, token = "shpat_test_token") {
    this.shop = shop;
    this.token = token;
  }

  /** Inject a failure for the next call of `op`. */
  failNext(op: string, kind: Failure) {
    this.failures.push({ op, kind });
  }

  /** sleep for the client: advances the fake clock (the bucket refills). */
  sleep = async (ms: number) => { this.clock += ms; };
  now = () => this.clock;

  private refill() {
    const t = this.clock;
    this.bucket.available = Math.min(this.bucket.max, this.bucket.available + (t - this.bucket.at) / 1000 * this.bucket.rate);
    this.bucket.at = t;
  }

  private cost(body: Record<string, unknown>, requested: number, actual: number | null) {
    body.extensions = { cost: { requestedQueryCost: requested, actualQueryCost: actual,
      throttleStatus: { maximumAvailable: this.bucket.max, currentlyAvailable: Math.floor(this.bucket.available), restoreRate: this.bucket.rate } } };
    return body;
  }

  addOrder(o: Partial<FakeOrder> & { id: string }) {
    const iso = new Date(this.clock).toISOString();
    this.orders.set(o.id, { createdAt: iso, updatedAt: iso, financial: "PAID", cancelledAt: null, total: "1000.00",
      currency: "INR", discountCodes: [], refunds: [], ...o });
  }

  codeCount(discountGid?: string): number {
    let n = 0;
    for (const d of this.discounts.values()) {
      if (discountGid && d.gid !== discountGid) continue;
      n += [...d.codes.values()].filter((g) => !d.deleted.has(g)).length;
    }
    return n;
  }

  private allCodes(): Set<string> {
    const s = new Set<string>();
    for (const d of this.discounts.values()) for (const c of d.codes.keys()) s.add(c);
    return s;
  }

  fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    if (!url.startsWith(`https://${this.shop}/admin/api/2026-10/graphql.json`)) return new Response("wrong url", { status: 404 });
    const hdr = new Headers(init?.headers);
    if (hdr.get("x-shopify-access-token") !== this.token) return new Response("", { status: 401 });
    const { query, variables } = JSON.parse(String(init?.body ?? "{}"));
    const op = /(?:query|mutation)\s+(\w+)/.exec(query)?.[1] ?? "unknown";
    this.calls.push({ op, variables });
    if (this.latencyMs) await new Promise((r) => setTimeout(r, this.latencyMs));

    const fi = this.failures.findIndex((f) => f.op === op);
    const failure = fi >= 0 ? this.failures.splice(fi, 1)[0].kind : null;
    if (failure === "network") throw new TypeError("fetch failed");
    if (failure === "http500") return new Response("internal", { status: 500 });

    this.refill();
    const requested = this.costs[op] ?? 10;
    if (failure === "throttle" || requested > this.bucket.available) {
      this.throttledAnswers++;
      return Response.json(this.cost(fixture("throttled"), requested, null));
    }
    this.bucket.available -= requested;

    const body = this.answer(op, variables ?? {}, failure);
    this.cost(body, requested, Math.min(requested, 12));
    if (failure === "lost") throw new TypeError("fetch failed (answer lost)");
    return Response.json(body);
  };

  // deno-lint-ignore no-explicit-any
  private answer(op: string, v: any, failure: Failure | null): any {
    switch (op) {
      case "ShoperksCohortDiscount": {
        if (failure === "userError") return fixture("discount_create_user_error");
        const code = String(v.input.code).toUpperCase();
        if (this.allCodes().has(code)) return fixture("discount_create_user_error");
        const f = fixture("discount_create");
        const gid = `gid://shopify/DiscountCodeNode/${++this.seq}`;
        const codeGid = `gid://shopify/DiscountRedeemCode/${++this.seq}`;
        this.discounts.set(gid, { gid, input: v.input, codes: new Map([[code, codeGid]]), deleted: new Set() });
        f.data.discountCodeBasicCreate.codeDiscountNode.id = gid;
        f.data.discountCodeBasicCreate.codeDiscountNode.codeDiscount.codes.nodes = [{ id: codeGid, code }];
        return f;
      }
      case "ShoperksDiscountByCode": {
        const code = String(v.code).toUpperCase();
        const f = fixture("discount_by_code");
        for (const d of this.discounts.values()) {
          const g = d.codes.get(code);
          if (g && !d.deleted.has(g)) {
            f.data.codeDiscountNodeByCode.id = d.gid;
            f.data.codeDiscountNodeByCode.codeDiscount.codes.nodes = [{ id: g, code }];
            return f;
          }
        }
        f.data.codeDiscountNodeByCode = null;
        return f;
      }
      case "ShoperksBulkAdd": {
        const d = this.discounts.get(v.discountId);
        const f = fixture("bulk_add");
        if (!d) {
          f.data.discountRedeemCodeBulkAdd = { bulkCreation: null, userErrors: [{ field: ["discountId"], code: "INVALID", message: "Discount does not exist" }] };
          return f;
        }
        if (v.codes.length > 250) {
          f.data.discountRedeemCodeBulkAdd = { bulkCreation: null, userErrors: [{ field: ["codes"], code: "TOO_MANY", message: "Maximum: 250 codes" }] };
          return f;
        }
        const existing = this.allCodes();
        const results = (v.codes as { code: string }[]).map(({ code }) => {
          const c = code.toUpperCase();
          if (existing.has(c)) return { code: c, gid: null, error: "must be unique. Please try a different code." };
          existing.add(c);
          const gid = `gid://shopify/DiscountRedeemCode/${++this.seq}`;
          d.codes.set(c, gid);
          return { code: c, gid, error: null };
        });
        const id = `gid://shopify/DiscountRedeemCodeBulkCreation/${++this.seq}`;
        this.bulks.set(id, { discountGid: d.gid, results, polls: 0 });
        f.data.discountRedeemCodeBulkAdd.bulkCreation.id = id;
        return f;
      }
      case "ShoperksBulkStatus": {
        const b = this.bulks.get(v.id);
        const f = fixture("bulk_status");
        if (!b) { f.data.discountRedeemCodeBulkCreation = null; return f; }
        const done = b.polls++ >= this.bulkDelayPolls;
        const start = v.after ? Number(v.after) : 0;
        const page = b.results.slice(start, start + 100);
        const x = f.data.discountRedeemCodeBulkCreation;
        x.id = v.id; x.done = done; x.codesCount = b.results.length;
        x.importedCount = done ? b.results.filter((r) => !r.error).length : 0;
        x.failedCount = done ? b.results.filter((r) => r.error).length : 0;
        x.codes.nodes = done ? page.map((r) => ({
          code: r.code,
          discountRedeemCode: r.gid ? { id: r.gid, code: r.code } : null,
          errors: r.error ? [{ message: r.error, field: ["code"], code: null }] : [],
        })) : [];
        const more = done && start + 100 < b.results.length;
        x.codes.pageInfo = { hasNextPage: more, endCursor: more ? String(start + 100) : null };
        return f;
      }
      case "ShoperksBulkDelete": {
        const d = this.discounts.get(v.discountId);
        const f = fixture("bulk_delete");
        if (!d) {
          f.data.discountCodeRedeemCodeBulkDelete = { job: null, userErrors: [{ field: ["discountId"], code: "INVALID", message: "Discount does not exist" }] };
          return f;
        }
        for (const id of v.ids ?? []) d.deleted.add(id);
        this.deletes.push({ discountGid: d.gid, ids: [...(v.ids ?? [])] });
        return f;
      }
      case "ShoperksDiscountCodes": {
        const d = this.discounts.get(v.id);
        const all = d ? [...d.codes.entries()].filter(([, g]) => !d.deleted.has(g)) : [];
        const start = v.after ? Number(v.after) : 0;
        const page = all.slice(start, start + 100);
        const more = start + 100 < all.length;
        return { data: { codeDiscountNode: d ? { codeDiscount: { codes: {
          nodes: page.map(([code, id]) => ({ id, code })),
          pageInfo: { hasNextPage: more, endCursor: more ? String(start + 100) : null },
        } } } : null } };
      }
      case "ShoperksOrderCheck": {
        const id = String(v.id).split("/").pop()!;
        const o = this.orders.get(id);
        const f = fixture("order");
        if (!o) { f.data.order = null; return f; }
        Object.assign(f.data.order, {
          id: `gid://shopify/Order/${o.id}`, legacyResourceId: o.id, createdAt: o.createdAt, displayFinancialStatus: o.financial,
          cancelledAt: o.cancelledAt, currentTotalPriceSet: { shopMoney: { amount: o.total, currencyCode: o.currency } },
        });
        return f;
      }
      case "ShoperksReconcile": {
        const since = /updated_at:>='([^']+)'/.exec(String(v.q))?.[1];
        const all = [...this.orders.values()].filter((o) => !since || o.updatedAt >= since)
          .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
        const start = v.after ? Number(v.after) : 0;
        const page = all.slice(start, start + 50);
        const more = start + 50 < all.length;
        const f = fixture("orders_reconcile");
        f.data.orders.nodes = page.map((o) => ({
          id: `gid://shopify/Order/${o.id}`, legacyResourceId: o.id, createdAt: o.createdAt, updatedAt: o.updatedAt,
          displayFinancialStatus: o.financial, cancelledAt: o.cancelledAt, discountCodes: o.discountCodes,
          totalPriceSet: { shopMoney: { amount: o.total, currencyCode: o.currency } },
          currentTotalPriceSet: { shopMoney: { amount: o.total, currencyCode: o.currency } },
          refunds: o.refunds.map((r) => ({ id: `gid://shopify/Refund/${r.id}`, createdAt: r.createdAt,
            totalRefundedSet: { shopMoney: { amount: r.amount } } })),
        }));
        f.data.orders.pageInfo = { hasNextPage: more, endCursor: more ? String(start + 50) : null };
        return f;
      }
      default:
        return { errors: [{ message: `unknown operation ${op}` }] };
    }
  }
}
