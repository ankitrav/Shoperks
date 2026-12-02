// Shoperks /metrics query module (SCOPE 6.1 + 8, SCOPE_U2 3.6 + 11). Pure shaping over rows from fn_metrics_rows_v2
// (migration 020; 010's fn_metrics_rows is no longer called). Used by the `admin` function for
// GET /api/admin/metrics. No Deno/Node APIs.
//
// Shared numbers (host and advertiser read the SAME t_daily_metrics rows, so they always agree): serves, claims,
// verifiedClaims, redemptions, reversals, redeemedGmv, shopClicks, autoApplyShare, attributedOrders.
// Advertiser only (null for hosts): remindersSent, redeemedAfterReminder(+Rate), expiredClaims, expiredUnused(+Rate),
// daysToRedeem. Host only (null for advertisers): impressions, clicks, clickRate, hostEarnings.
// Advertisers never get a host id, name or domain: rows are by day, offer, or host category (groupBy=host_category,
// small groups merged into "Other stores" in SQL).

export type Role = "host" | "advertiser";
export type GroupBy = "day" | "brand" | "deal" | "host_category";
export type Rpc = (fn: string, args: Record<string, unknown>) => Promise<unknown>;

export interface Metrics {
  impressions: number | null; // host only (null for advertiser: banner loads are host-level)
  clicks: number | null; // host only
  serves: number;
  claims: number;
  verifiedClaims: number;
  redemptions: number;
  reversals: number;
  redeemedGmv: number;
  hostEarnings: number | null; // U3, host view only (null for advertiser)
  advertiserSpend: number | null; // U3, advertiser view only (null for host)
  clickRate: number | null; // host: clicks / impressions
  claimRate: number | null; // totals/day rows: host claims / clicks, advertiser claims / serves; brand/deal rows: claims / serves
  redemptionRate: number | null; // redemptions / claims (same range)
  // Update 2 (SCOPE_U2 11)
  shopClicks: number; // distinct (order, offer) pairs that opened the brand's store link
  autoApplyShare: number | null; // shop clicks with the code already applied / shop clicks
  attributedOrders: number; // confirmed advertiser orders matched to a serve by token and/or code (30 days)
  remindersSent: number | null; // advertiser only
  redeemedAfterReminder: number | null; // advertiser only, by reminder send day
  redeemedAfterReminderRate: number | null; // advertiser only: redeemedAfterReminder / remindersSent
  expiredClaims: number | null; // advertiser only, by expiry day
  expiredUnused: number | null; // advertiser only
  expiredUnusedRate: number | null; // advertiser only: expiredUnused / expiredClaims
  daysToRedeem: number | null; // advertiser only: median days claim -> use, claims made in the range
}

export interface MetricsRow extends Metrics {
  key: string; // YYYY-MM-DD for day, brandId or dealId as string
  label: string | null; // brand name or deal title (null for day)
}

export interface MetricsResponse {
  role: Role;
  from: string;
  to: string;
  groupBy: GroupBy;
  tz: "UTC";
  dealId?: string;
  totals: Metrics;
  rows: MetricsRow[];
}

export interface RawRow {
  key: string;
  label: string | null;
  impressions: number | string;
  clicks: number | string;
  serves: number | string;
  claims: number | string;
  verified_claims: number | string;
  redemptions: number | string;
  reversals: number | string;
  redeemed_gmv: number | string;
  host_earnings: number | string;
  advertiser_spend: number | string;
  shop_clicks?: number | string;
  shop_clicks_auto?: number | string;
  attributed_orders?: number | string;
  reminders_sent?: number | string;
  redeemed_after_reminder?: number | string;
  expired_claims?: number | string;
  expired_unused?: number | string;
}

export interface MetricsQuery {
  role: Role;
  from: string;
  to: string;
  groupBy: GroupBy;
  dealId?: number;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_RANGE_DAYS = 366;

function ratio(a: number | null, b: number | null): number | null {
  if (a === null || b === null || !b) return null;
  return Math.round((a / b) * 10000) / 10000;
}

function addDays(day: string, n: number): string {
  const t = Date.parse(day + "T00:00:00Z") + n * 86400000;
  return new Date(t).toISOString().slice(0, 10);
}

export function parseMetricsQuery(
  params: URLSearchParams,
  todayUtc: string = new Date().toISOString().slice(0, 10),
): MetricsQuery | { error: string } {
  const role = (params.get("role") || "host") as Role;
  const groupBy = (params.get("groupBy") || "day") as GroupBy;
  const to = params.get("to") || todayUtc;
  const from = params.get("from") || addDays(to, -29);
  if (!["host", "advertiser"].includes(role)) return { error: "invalid_role" };
  if (!["day", "brand", "deal", "host_category"].includes(groupBy)) return { error: "invalid_group_by" };
  if (groupBy === "host_category" && role !== "advertiser") return { error: "invalid_group_by" };
  const deal = params.get("dealId");
  if (deal !== null && !/^[1-9]\d{0,14}$/.test(deal)) return { error: "invalid_deal" };
  if (!DATE_RE.test(from) || !DATE_RE.test(to) || isNaN(Date.parse(from)) || isNaN(Date.parse(to))) {
    return { error: "invalid_range" };
  }
  const days = (Date.parse(to) - Date.parse(from)) / 86400000 + 1;
  if (days < 1 || days > MAX_RANGE_DAYS) return { error: "invalid_range" };
  return deal === null ? { role, from, to, groupBy } : { role, from, to, groupBy, dealId: Number(deal) };
}

function num(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

type Counts = ReturnType<typeof fromRaw>;

function finish(role: Role, base: Counts, daysToRedeem: number | null = null): Metrics {
  const host = role === "host";
  const adv = (n: number) => (host ? null : n);
  const { shopClicksAuto, ...shown } = base;
  const m = {
    ...shown,
    impressions: host ? base.impressions : null,
    clicks: host ? base.clicks : null,
    hostEarnings: host ? base.hostEarnings : null,
    advertiserSpend: host ? null : base.advertiserSpend,
  };
  return {
    ...m,
    redeemedGmv: Math.round(m.redeemedGmv * 100) / 100,
    clickRate: host ? ratio(m.clicks, m.impressions) : null,
    claimRate: host ? ratio(m.claims, m.clicks) : ratio(m.claims, m.serves),
    redemptionRate: ratio(m.redemptions, m.claims),
    autoApplyShare: ratio(shopClicksAuto, m.shopClicks),
    remindersSent: adv(m.remindersSent),
    redeemedAfterReminder: adv(m.redeemedAfterReminder),
    redeemedAfterReminderRate: host ? null : ratio(m.redeemedAfterReminder, m.remindersSent),
    expiredClaims: adv(m.expiredClaims),
    expiredUnused: adv(m.expiredUnused),
    expiredUnusedRate: host ? null : ratio(m.expiredUnused, m.expiredClaims),
    daysToRedeem: host ? null : daysToRedeem,
  };
}

function fromRaw(r: RawRow) {
  return {
    impressions: num(r.impressions),
    clicks: num(r.clicks),
    serves: num(r.serves),
    claims: num(r.claims),
    verifiedClaims: num(r.verified_claims),
    redemptions: num(r.redemptions),
    reversals: num(r.reversals),
    redeemedGmv: num(r.redeemed_gmv),
    hostEarnings: num(r.host_earnings),
    advertiserSpend: num(r.advertiser_spend),
    shopClicks: num(r.shop_clicks),
    shopClicksAuto: num(r.shop_clicks_auto),
    attributedOrders: num(r.attributed_orders),
    remindersSent: num(r.reminders_sent),
    redeemedAfterReminder: num(r.redeemed_after_reminder),
    expiredClaims: num(r.expired_claims),
    expiredUnused: num(r.expired_unused),
  };
}

/** Median days from claim to use, from fn_redeem_days: key '' = total, else deal id. */
export interface RedeemDaysRow {
  key: string;
  median_days: number | string | null;
  n: number | string;
}

export function shapeMetrics(raw: RawRow[], q: MetricsQuery, redeemDays: RedeemDaysRow[] = []): MetricsResponse {
  const days = new Map(redeemDays.map((r) => [String(r.key), r.median_days === null ? null : num(r.median_days)]));
  const zero = fromRaw({} as RawRow);
  const tot = { ...zero };
  for (const r of raw) {
    const v = fromRaw(r);
    for (const k of Object.keys(tot) as (keyof typeof tot)[]) tot[k] += v[k];
  }
  let rows: MetricsRow[];
  if (q.groupBy === "day") {
    // Dense series: one row per UTC day so charts need no gap handling.
    const byDay = new Map(raw.map((r) => [r.key, r]));
    rows = [];
    for (let d = q.from; d <= q.to; d = addDays(d, 1)) {
      const r = byDay.get(d);
      rows.push({ key: d, label: null, ...finish(q.role, r ? fromRaw(r) : zero) });
    }
  } else {
    // Brand/deal rows: host-level impressions/clicks live under key "0"; they count in totals only.
    rows = raw
      .filter((r) => String(r.key) !== "0")
      .map((r) => {
        const m = finish(q.role, fromRaw(r), q.groupBy === "deal" ? days.get(String(r.key)) ?? null : null);
        // Per brand/deal the claim rate is always claims / serves (offer views), for both roles.
        return { key: String(r.key), label: r.label, ...m, impressions: null, clicks: null, clickRate: null,
          claimRate: ratio(m.claims, m.serves) };
      })
      // Most claims first; the merged "Other stores" bucket (host_category key "_other") always last.
      .sort((a, b) => Number(a.key === "_other") - Number(b.key === "_other") || b.claims - a.claims ||
        b.serves - a.serves || a.key.localeCompare(b.key));
  }
  const out: MetricsResponse = { role: q.role, from: q.from, to: q.to, groupBy: q.groupBy, tz: "UTC",
    totals: finish(q.role, tot, days.get("") ?? null), rows };
  if (q.dealId !== undefined) out.dealId = String(q.dealId);
  return out;
}

/** One call for the admin handler: shopId comes from the verified session token, never from the request. */
export async function getMetrics(
  rpc: Rpc,
  shopId: number,
  params: URLSearchParams,
  todayUtc?: string,
): Promise<{ status: number; body: MetricsResponse | { error: string } }> {
  const q = parseMetricsQuery(params, todayUtc);
  if ("error" in q) return { status: 400, body: q };
  if (q.role === "advertiser" && !(await rpc("fn_metrics_advertiser_on", { p_shop_id: shopId }))) {
    return { status: 403, body: { error: "advertiser_not_enabled" } };
  }
  const deal = q.dealId ?? null;
  const raw = (await rpc("fn_metrics_rows_v2", {
    p_role: q.role, p_shop_id: shopId, p_from: q.from, p_to: q.to, p_group_by: q.groupBy, p_deal_id: deal,
  })) as RawRow[] | null;
  const redeemDays = q.role === "advertiser"
    ? ((await rpc("fn_redeem_days", { p_shop_id: shopId, p_from: q.from, p_to: q.to, p_deal_id: deal })) as RedeemDaysRow[] | null)
    : null;
  return { status: 200, body: shapeMetrics(raw ?? [], q, redeemDays ?? []) };
}
