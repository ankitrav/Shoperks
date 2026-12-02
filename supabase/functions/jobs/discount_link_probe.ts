// Job discount_link_probe (SCOPE_U2 5.1): daily, and on demand for one brand (advertiser enable, link-check).
// For each advertiser brand with a known primary domain: probe https://{domain}/discount/SPPROBE?redirect=%2F and
// store 'auto' or 'copy' (fn_link_probe_set). Never uses a real code. Sequential, 5 s timeout per store.

import type { Rpc } from "../_shared/db.ts";
import { type FetchLike, probeDiscountLink } from "../_shared/link_probe.ts";

export interface ProbeDeps {
  rpc: Rpc;
  fetch?: FetchLike;
  timeoutMs?: number;
}

export async function runDiscountLinkProbe(deps: ProbeDeps, opts: { brandId?: number | null; limit?: number } = {}) {
  const rows = (await deps.rpc("fn_link_probe_targets", { p_limit: opts.limit ?? 50, p_brand_id: opts.brandId ?? null })) as
    { brand_id: number | string; host: string }[] | null;
  let auto = 0, copy = 0;
  const results: { brandId: number; mode: string; why: string }[] = [];
  for (const r of rows ?? []) {
    const res = await probeDiscountLink(r.host, deps.fetch ?? fetch, deps.timeoutMs ?? 5000);
    await deps.rpc("fn_link_probe_set", { p_brand_id: Number(r.brand_id), p_mode: res.mode, p_host: r.host });
    if (res.mode === "auto") auto++; else copy++;
    results.push({ brandId: Number(r.brand_id), mode: res.mode, why: res.why });
  }
  return { checked: results.length, auto, copy, results };
}
