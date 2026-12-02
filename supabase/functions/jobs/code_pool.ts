// jobs/code_pool_refill (every 10 min; WP9, SCOPE_U2 3.4, SCOPE 7.3).
//
//   0. lease: one runner at a time (fn_job_lease), so two overlapping cron calls never import twice
//   1. tick (DB only): cohorts whose serve window ended -> closed, their unassigned codes -> void
//   2. poll running bulk creations -> codes available (with their DiscountRedeemCode id) or failed; a code a
//      retried job reports as "already taken" is looked up first and made available only if it belongs to this
//      cohort's own discount (review U2 L2)
//   3. open the next cohort of every live unique deal 24 h before the current one ends; create its Shopify
//      discount (first code registered in the DB BEFORE the call, so a lost answer is recovered by
//      codeDiscountNodeByCode instead of creating a second discount)
//   4. refill open cohorts below the watermark: batches of <= 250 new codes (inserted first, globally unique)
//      -> discountRedeemCodeBulkAdd -> job running
//   5. delete void codes on Shopify by id (discountCodeRedeemCodeBulkDelete), never by search
//
// Exactly-once guarantees live in SQL: uq_issued_code_norm (no duplicate code anywhere), fn_claim_offer's
// row lock + skip locked (one code -> one claim), current-cohort filter (no code of an ended window is issued).
// Shopify errors are caught per item and counted; the next run continues where this one stopped.

import type { Rpc } from "../_shared/db.ts";
import {
  bulkAddCodes, BULK_MAX, cohortDiscountInput, createCohortDiscount, deleteRedeemCodes, findDiscountByCode,
  generateCode, generateCodes, listDiscountCodes, pollBulkCreation,
} from "../_shared/discounts.ts";
import { type ShopifyClient, ShopifyGraphqlError } from "../_shared/shopify.ts";

export interface PoolDeps {
  rpc: Rpc;
  /** Client for an advertiser shop with write_discounts, or null (no token, scope missing). */
  client: (shopDomain: string, shopId: number) => Promise<ShopifyClient | null>;
  random?: (n: number) => Uint8Array;
  now?: () => Date;
  holder?: string;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

type Row = Record<string, unknown>;
const rows = (d: unknown): Row[] => (d == null ? [] : (Array.isArray(d) ? d : [d]) as Row[]);
const n = (v: unknown) => Number(v);

export const LEASE_SECONDS = 540;

export async function runCodePoolRefill(deps: PoolDeps): Promise<Record<string, unknown>> {
  const holder = deps.holder ?? crypto.randomUUID();
  const won = await deps.rpc("fn_job_lease", { p_name: "code_pool_refill", p_seconds: LEASE_SECONDS, p_holder: holder });
  if (won !== true) return { skipped: "lease_held" };
  const stats = { closed: 0, voided: 0, polled: 0, imported: 0, importFailed: 0, opened: 0, discountsCreated: 0,
    recovered: 0, retired: 0, batches: 0, codesRequested: 0, deleted: 0, errors: 0, noClient: 0, ownerChecked: 0 };
  const clients = new Map<number, ShopifyClient | null>();
  const clientFor = async (shop: string, id: number) => {
    if (!clients.has(id)) {
      let c: ShopifyClient | null = null;
      try { c = await deps.client(shop, id); } catch { c = null; }
      clients.set(id, c);
    }
    const c = clients.get(id) ?? null;
    if (!c) stats.noClient++;
    return c;
  };
  const fail = (step: string, e: unknown, extra: Record<string, unknown>) => {
    stats.errors++;
    deps.log?.(`code_pool ${step} failed`, { ...extra, error: (e as Error)?.message });
  };

  try {
    // 1. close and void (DB only)
    const t = rows(await deps.rpc("fn_cohort_tick", {}))[0] ?? {};
    stats.closed = n(t.closed ?? 0);
    stats.voided = n(t.voided ?? 0);

    // 2. poll running imports
    for (const j of rows(await deps.rpc("fn_code_imports_running", { p_limit: 50 }))) {
      const c = await clientFor(String(j.shop_domain), n(j.shop_id));
      if (!c) continue;
      try {
        const st = await pollBulkCreation(c, String(j.bulk_gid));
        stats.polled++;
        if (!st.done) continue;
        const r = rows(await deps.rpc("fn_code_import_finish", { p_job_id: n(j.job_id), p_results: st.results }))[0] ?? {};
        stats.imported += n(r.imported ?? 0);
        stats.importFailed += n(r.failed ?? 0);
      } catch (e) {
        fail("poll", e, { jobId: j.job_id });
      }
    }

    // 2b. owner check (review U2 L2): never hand out a code another discount on the store already uses
    for (const o of rows(await deps.rpc("fn_code_owner_checks", { p_limit: 100 }))) {
      const c = await clientFor(String(o.shop_domain), n(o.shop_id));
      if (!c) continue;
      try {
        const found = await findDiscountByCode(c, String(o.code));
        await deps.rpc("fn_code_owner_set", {
          p_code_id: n(o.code_id), p_owner_discount_gid: found?.discountGid ?? null, p_code_gid: found?.initialCodeGid ?? null,
        });
        stats.ownerChecked++;
      } catch (e) {
        fail("owner_check", e, { codeId: o.code_id });
      }
    }

    // 3. open next cohorts, then create every pending cohort discount
    for (const d of rows(await deps.rpc("fn_cohorts_to_open", { p_lead_hours: 24, p_limit: 50 }))) {
      const opened = rows(await deps.rpc("fn_cohort_open", { p_deal_id: n(d.deal_id) }));
      if (opened.length) stats.opened++;
    }
    for (const co of rows(await deps.rpc("fn_cohorts_creating", { p_limit: 50 }))) {
      const c = await clientFor(String(co.shop_domain), n(co.shop_id));
      if (!c) continue;
      await createDiscountForCohort(deps, c, co, stats).catch((e) => fail("create", e, { cohortId: co.cohort_id }));
    }

    // 4. refill
    for (const p of rows(await deps.rpc("fn_cohort_refill_plan", { p_max_per_cohort: 1000, p_limit: 50 }))) {
      const c = await clientFor(String(p.shop_domain), n(p.shop_id));
      if (!c) continue;
      let need = n(p.need);
      while (need > 0) {
        const size = Math.min(need, BULK_MAX);
        need -= size;
        const created = rows(await deps.rpc("fn_code_import_create", {
          p_cohort_id: n(p.cohort_id), p_codes: generateCodes(size, p.code_prefix as string | null, deps.random),
        }))[0];
        const codes = (created?.codes ?? []) as string[];
        if (!created || !codes.length) break;
        stats.batches++;
        stats.codesRequested += codes.length;
        try {
          const bulk = await bulkAddCodes(c, String(p.discount_gid), codes);
          await deps.rpc("fn_code_import_started", { p_job_id: n(created.job_id), p_bulk_gid: bulk });
        } catch (e) {
          if (e instanceof ShopifyGraphqlError && e.unknownOutcome) {
            // Shopify may have accepted it: keep the job queued; codes stay pending (never issued) until a
            // later run lists the discount's codes (fn_code_import_finish via recoverUnknownImports).
            fail("bulk_add_unknown", e, { cohortId: p.cohort_id });
            await recoverUnknownImport(deps, c, n(created.job_id), String(p.discount_gid), codes).catch(() => {});
          } else {
            await deps.rpc("fn_code_import_failed", { p_job_id: n(created.job_id), p_error: (e as Error)?.message ?? "error" });
            if (/does not exist/i.test((e as Error)?.message ?? "")) {
              // The merchant deleted the discount: retire the cohort; the next run opens a new one.
              await deps.rpc("fn_cohort_void", { p_cohort_id: n(p.cohort_id), p_reason: (e as Error).message });
              stats.retired++;
            } else {
              fail("bulk_add", e, { cohortId: p.cohort_id });
            }
          }
          break;
        }
      }
    }

    // 5. delete void codes on Shopify
    for (const v of rows(await deps.rpc("fn_void_codes_to_delete", { p_per_cohort: 250, p_limit: 20 }))) {
      const c = await clientFor(String(v.shop_domain), n(v.shop_id));
      if (!c) continue;
      try {
        const ids = (v.code_ids as (string | number)[]).map(Number);
        let gids = v.gids as (string | null)[];
        if (gids.some((g) => !g)) {
          const listed = await listDiscountCodes(c, String(v.discount_gid));
          await deps.rpc("fn_code_gids_set", { p_cohort_id: n(v.cohort_id), p_pairs: listed });
          const byCode = new Map(listed.map((x) => [x.code.toUpperCase(), x.gid]));
          gids = (v.codes as string[]).map((code, i) => gids[i] ?? byCode.get(code.toUpperCase()) ?? null);
        }
        const pairs = ids.map((id, i) => ({ id, gid: gids[i] }));
        const known = pairs.filter((x) => x.gid) as { id: number; gid: string }[];
        if (known.length) await deleteRedeemCodes(c, String(v.discount_gid), known.map((x) => x.gid));
        // Codes Shopify does not have (never imported) need no delete either.
        const done = await deps.rpc("fn_void_codes_deleted", { p_ids: pairs.map((x) => x.id) });
        stats.deleted += n(done ?? 0);
      } catch (e) {
        fail("delete", e, { cohortId: v.cohort_id });
      }
    }
  } finally {
    await deps.rpc("fn_job_release", { p_name: "code_pool_refill", p_holder: holder }).catch(() => {});
  }
  return stats;
}

async function createDiscountForCohort(deps: PoolDeps, c: ShopifyClient, co: Row, stats: Record<string, number>) {
  const cohortId = n(co.cohort_id);
  // A previous attempt registered a first code: maybe the discount exists already (lost answer).
  if (co.initial_code) {
    const found = await findDiscountByCode(c, String(co.initial_code));
    if (found) {
      await deps.rpc("fn_cohort_live", { p_cohort_id: cohortId, p_discount_gid: found.discountGid, p_initial_code_gid: found.initialCodeGid });
      stats.recovered++;
      return;
    }
  }
  let code = co.initial_code ? String(co.initial_code) : "";
  for (let i = 0; !code && i < 5; i++) {
    const candidate = generateCode(co.code_prefix as string | null, deps.random);
    if (await deps.rpc("fn_cohort_initial_code", { p_cohort_id: cohortId, p_code: candidate }) === true) code = candidate;
  }
  if (!code) throw new Error("could not register an initial code");
  const now = (deps.now ?? (() => new Date()))().toISOString();
  try {
    const input = cohortDiscountInput(co as unknown as Parameters<typeof cohortDiscountInput>[0], code, now);
    const created = await createCohortDiscount(c, input);
    await deps.rpc("fn_cohort_live", { p_cohort_id: cohortId, p_discount_gid: created.discountGid, p_initial_code_gid: created.initialCodeGid });
    stats.discountsCreated++;
  } catch (e) {
    await deps.rpc("fn_cohort_create_attempt", { p_cohort_id: cohortId, p_error: (e as Error)?.message ?? "error" });
    throw e;
  }
}

/** After an unknown bulk-add outcome: whatever codes the discount has now are imported, the rest failed. */
async function recoverUnknownImport(deps: PoolDeps, c: ShopifyClient, jobId: number, discountGid: string, codes: string[]) {
  await deps.rpc("fn_code_import_started", { p_job_id: jobId, p_bulk_gid: null });
  const listed = new Map((await listDiscountCodes(c, discountGid)).map((x) => [x.code.toUpperCase(), x.gid]));
  const results = codes.map((code) => {
    const gid = listed.get(code.toUpperCase()) ?? null;
    return { code, gid, error: gid ? null : "not created" };
  });
  await deps.rpc("fn_code_import_finish", { p_job_id: jobId, p_results: results });
}
