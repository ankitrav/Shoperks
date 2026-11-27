// Shoperks /metrics query module (SCOPE 6.1 + 8). Pure shaping over rows from fn_metrics_rows
// (010_metrics_rollup_offer_engine.sql). Used by the `admin` function (builder A) for
// GET /api/admin/metrics and for bootstrap.summary30d. No Deno/Node APIs.

export type Role = "host" | "advertiser";
export type GroupBy = "day" | "brand" | "deal";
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
): { role: Role; from: string; to: string; groupBy: GroupBy } | { error: string } {
  const role = (params.get("role") || "host") as Role;
  const groupBy = (params.get("groupBy") || "day") as GroupBy;
  const to = params.get("to") || todayUtc;
  const from = params.get("from") || addDays(to, -29);
  if (!["host", "advertiser"].includes(role)) return { error: "invalid_role" };
  if (!["day", "brand", "deal"].includes(groupBy)) return { error: "invalid_group_by" };
  if (!DATE_RE.test(from) || !DATE_RE.test(to) || isNaN(Date.parse(from)) || isNaN(Date.parse(to))) {
    return { error: "invalid_range" };
  }
  const days = (Date.parse(to) - Date.parse(from)) / 86400000 + 1;
  if (days < 1 || days > MAX_RANGE_DAYS) return { error: "invalid_range" };
  return { role, from, to, groupBy };
}

function num(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

type Counts = ReturnType<typeof fromRaw>;

function finish(role: Role, base: Counts): Metrics {
  const host = role === "host";
  const m = {
    ...base,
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
  };
}

export function shapeMetrics(
  raw: RawRow[],
  q: { role: Role; from: string; to: string; groupBy: GroupBy },
): MetricsResponse {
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
        const m = finish(q.role, fromRaw(r));
        // Per brand/deal the claim rate is always claims / serves (offer views), for both roles.
        return { key: String(r.key), label: r.label, ...m, impressions: null, clicks: null, clickRate: null,
          claimRate: ratio(m.claims, m.serves) };
      })
      .sort((a, b) => b.claims - a.claims || b.serves - a.serves || a.key.localeCompare(b.key));
  }
  return { role: q.role, from: q.from, to: q.to, groupBy: q.groupBy, tz: "UTC", totals: finish(q.role, tot), rows };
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
  const raw = (await rpc("fn_metrics_rows", {
    p_role: q.role, p_shop_id: shopId, p_from: q.from, p_to: q.to, p_group_by: q.groupBy,
  })) as RawRow[] | null;
  return { status: 200, body: shapeMetrics(raw ?? [], q) };
}
