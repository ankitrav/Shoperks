// GET /api/admin/advertiser/offers/:id/lift?from=YYYY-MM-DD&to=YYYY-MM-DD (SCOPE_U2 7.4, 10.2; WP21).
// The coupon lift report of ONE of the calling advertiser's own offers. Ownership is checked in SQL
// (fn_advertiser_lift: brand.shop_id = the shop from the ID token); the statistics are api/lib/lift.ts.
//   200 {status, arms:{coupon, link}, diff, revenueDiff, relativeLift, warnings, headline, message, limits, ...}
//   404 offer_not_found (not this shop's offer) | not_in_test (lift test off and never had a link-arm serve)
//   400 invalid_range
import { errorJson, json } from "../_shared/http.ts";
import { armCounts, liftConfigFrom, liftReport } from "../api/lib/lift.ts";
import type { AdminContext, Route } from "./handler.ts";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const offerId = (s: string) => (/^\d{1,15}$/.test(s) ? Number(s) : null);

function dateParam(v: string | null): string | null | undefined {
  if (v === null || v === "") return null;
  if (!DATE_RE.test(v) || !Number.isFinite(Date.parse(v + "T00:00:00Z"))) return undefined;
  return v;
}

export async function liftRoute(ctx: AdminContext, params: Record<string, string>): Promise<Response> {
  const dealId = offerId(params.id);
  if (dealId === null) return errorJson("offer_not_found", 404);
  const from = dateParam(ctx.url.searchParams.get("from"));
  const to = dateParam(ctx.url.searchParams.get("to"));
  if (from === undefined || to === undefined || (from && to && from > to)) return errorJson("invalid_range", 400);
  const raw = await ctx.deps.db.rpc("fn_advertiser_lift", { p_shop_id: ctx.shopId, p_deal_id: dealId, p_from: from, p_to: to });
  const r = (typeof raw === "string" ? JSON.parse(raw) : raw) as Record<string, unknown> | null;
  if (!r || r.error) return errorJson(String(r?.error ?? "offer_not_found"), 404);
  const arms = (r.arms ?? {}) as Record<string, Record<string, unknown>>;
  const report = liftReport(armCounts(arms.coupon), armCounts(arms.link), liftConfigFrom(r.config as Record<string, unknown>));
  return json({
    offerId: String(r.dealId),
    inTest: r.liftTest === true,
    running: r.liftTest === true && r.flagOn === true,
    controlShare: Number(r.controlBp) / 10_000,
    currency: r.currency ?? null,
    from: r.from,
    to: r.to,
    tz: "UTC",
    ...report,
  });
}

export const liftRoutes: Record<string, Route> = {
  "GET /advertiser/offers/:id/lift": liftRoute,
};
