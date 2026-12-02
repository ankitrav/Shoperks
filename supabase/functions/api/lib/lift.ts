// Coupon lift test report (SCOPE_U2 7.3, 7.4; WP21). Pure module: no I/O, runs under Deno and Node 22.
//
// Statistics only, no model and nothing fitted: per offer and per arm we count serves (n), token-attributed
// confirmed orders (x), the sum and sum of squares of their totals (S, Q) from fn_lift_counts (migration 016),
// and compare the arms with textbook intervals:
//   order rate        p = x / n, Wilson score interval per arm (z = 1.96)
//   difference        d = p_coupon - p_link, 95% Newcombe hybrid score interval (Newcombe 1998, method 10):
//                     L = d - sqrt((p1 - l1)^2 + (u2 - p2)^2),  U = d + sqrt((u1 - p1)^2 + (p2 - l2)^2)
//   revenue per serve m = S / n (orders with no purchase count as 0), var = (Q - S^2 / n) / (n - 1),
//                     difference CI dm +/- z * sqrt(var1 / n1 + var2 / n2) (Welch, normal approximation)
//   S and Q are per serve: fn_lift_counts sums the orders of one serve token first (review U2 L3).
//   The two differences use z = 2.576 (99%), not 1.96: the report updates continuously and the advertiser can look
//   at any time, so a wider range keeps repeated looks from calling a chance difference a result (review U2 L3).
//   relative lift     p1 / p2 - 1, only when the link arm has at least 10 orders
// The report never claims an effect it cannot support: "Not enough data yet" below the minimum sample
// (t_targeting_config.lift), "No clear difference yet" while the interval includes 0.
// Only the advertiser who owns the offer ever sees it (admin/lift.ts checks ownership in SQL).

export const Z95 = 1.959963984540054;
/** z for the coupon-vs-link differences (99%), see the header. Per-arm rates keep their 95% Wilson interval. */
export const Z_DIFF = 2.5758293035489004;

export interface ArmCounts {
  serves: number; // n: distinct orders (pids) that were served this offer in this arm
  orders: number; // x: of those, serves with a confirmed advertiser order carrying the serve's token
  ordersAny: number; // secondary: token or code match (coupon arm gets extra credit: codes survive sessions)
  revenue: number; // S: sum of the token-matched order totals
  revenueSq: number; // Q: sum of their squares
  claims: number; // coupon claims (link arm: always 0)
}

export interface LiftConfig {
  windowDays: number;
  minServesPerArm: number;
  minOrdersTotal: number;
  minOrdersControl: number;
  relativeMinControlOrders: number;
}

/** Same values as the 013 seed of t_targeting_config.lift (window_days, min_serves_per_arm, ...). */
export const DEFAULT_LIFT_CONFIG: LiftConfig = {
  windowDays: 30,
  minServesPerArm: 1000,
  minOrdersTotal: 30,
  minOrdersControl: 5,
  relativeMinControlOrders: 10,
};

export type LiftStatus = "not_enough_data" | "no_clear_difference" | "result";

export interface LiftReport {
  status: LiftStatus;
  arms: {
    coupon: ArmOut;
    link: ArmOut;
  };
  /** Incremental orders per 1,000 views (coupon minus link) with its 95% interval. null while not enough data. */
  diff: { ordersPer1000: number; ci: [number, number] } | null;
  /** Incremental revenue per view, advertiser currency, with its 95% interval. null while not enough data. */
  revenueDiff: { perServe: number; ci: [number, number]; clear: boolean } | null;
  /** p_coupon / p_link - 1, only when the link arm has >= 10 orders and the status is "result". */
  relativeLift: number | null;
  /** Which minimum-sample rules are not met yet (empty when there is enough data). */
  warnings: ("min_serves_per_arm" | "min_orders_total" | "min_orders_control")[];
  headline: string;
  message: string;
  limits: string[];
  minimums: { servesPerArm: number; ordersTotal: number; ordersControl: number };
}

export interface ArmOut {
  serves: number;
  orders: number;
  orderRate: number | null; // x / n
  ordersPer1000: number | null;
  ci: [number, number] | null; // Wilson 95% for the order rate
  revenuePerServe: number | null;
  ordersAny: number; // "includes code-only orders" (secondary, never used for the lift claim)
  claims: number;
}

function cnt(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}
function amt(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}
function num(v: unknown, def: number, min: number, max: number): number {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) && n >= min && n <= max ? n : def;
}

/** t_targeting_config.lift JSON -> config (missing or invalid values fall back to the defaults). */
export function liftConfigFrom(v: Record<string, unknown> | null | undefined): LiftConfig {
  const c = v ?? {};
  const D = DEFAULT_LIFT_CONFIG;
  return {
    windowDays: Math.round(num(c.window_days, D.windowDays, 1, 90)),
    minServesPerArm: Math.round(num(c.min_serves_per_arm, D.minServesPerArm, 1, 1e7)),
    minOrdersTotal: Math.round(num(c.min_orders_total, D.minOrdersTotal, 1, 1e6)),
    minOrdersControl: Math.round(num(c.min_orders_control, D.minOrdersControl, 1, 1e6)),
    relativeMinControlOrders: Math.round(num(c.relative_min_control_orders, D.relativeMinControlOrders, 1, 1e6)),
  };
}

/** Normalises one fn_lift_counts row (pg returns bigint and numeric as strings). */
export function armCounts(row: Record<string, unknown> | null | undefined): ArmCounts {
  const r = row ?? {};
  return {
    serves: cnt(r.serves),
    orders: cnt(r.orders_token ?? r.orders),
    ordersAny: cnt(r.orders_any ?? r.ordersAny),
    revenue: amt(r.gmv_token ?? r.revenue),
    revenueSq: amt(r.gmv_token_sq ?? r.revenueSq),
    claims: cnt(r.claims),
  };
}

/** Wilson score interval for x successes in n trials. [0, 1] when n = 0 (nothing known). */
export function wilson(x: number, n: number, z = Z95): [number, number] {
  if (!(n > 0)) return [0, 1];
  const p = x / n;
  const z2 = z * z;
  const den = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / den;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / den;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

/** Newcombe hybrid score interval for p1 - p2 (independent proportions). */
export function newcombe(x1: number, n1: number, x2: number, n2: number, z = Z95): { d: number; lo: number; hi: number } {
  const p1 = n1 > 0 ? x1 / n1 : 0;
  const p2 = n2 > 0 ? x2 / n2 : 0;
  const [l1, u1] = wilson(x1, n1, z);
  const [l2, u2] = wilson(x2, n2, z);
  const d = p1 - p2;
  return {
    d,
    lo: d - Math.sqrt((p1 - l1) ** 2 + (u2 - p2) ** 2),
    hi: d + Math.sqrt((u1 - p1) ** 2 + (p2 - l2) ** 2),
  };
}

/** Mean and sample variance of revenue per serve (every serve counts, 0 when it brought no order). */
export function revenueMoments(S: number, Q: number, n: number): { mean: number; variance: number } {
  if (!(n > 0)) return { mean: 0, variance: 0 };
  const mean = S / n;
  if (n < 2) return { mean, variance: 0 };
  return { mean, variance: Math.max(0, (Q - (S * S) / n) / (n - 1)) };
}

/** Welch-type normal interval for the difference in mean revenue per serve (coupon minus link). */
export function revenueDiff(c: ArmCounts, l: ArmCounts, z = Z95): { d: number; lo: number; hi: number } {
  const a = revenueMoments(c.revenue, c.revenueSq, c.serves);
  const b = revenueMoments(l.revenue, l.revenueSq, l.serves);
  const d = a.mean - b.mean;
  const se = Math.sqrt((c.serves > 0 ? a.variance / c.serves : 0) + (l.serves > 0 ? b.variance / l.serves : 0));
  return { d, lo: d - z * se, hi: d + z * se };
}

const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
const r2 = (v: number) => Math.round(v * 100) / 100;
const r1 = (v: number) => {
  const x = Math.round(v * 10) / 10;
  return Object.is(x, -0) ? 0 : x;
};
const fmt1 = (v: number) => r1(v).toLocaleString("en-US", { maximumFractionDigits: 1 });

/** The words of the report (SCOPE_U2 7.4). Plain sentences, no em dash, no claim the data cannot support. */
export const LIFT_TEXT = {
  notEnough: "Not enough data yet",
  noClear: "No clear difference yet",
  limits: (windowDays: number) => [
    `Both groups are measured the same way: orders on your store that came from the Shoperks link within ${windowDays} days, in the same browser.`,
    "Orders placed later on another device or browser are missed in both groups alike.",
    "Orders where the buyer typed the code later are counted separately (\"includes code-only orders\") and are not used for the result.",
    "This report updates every day. Because you can look at it at any time, the difference uses a wider 99% range before we call a result.",
  ],
};

function armOut(a: ArmCounts): ArmOut {
  const rate = a.serves > 0 ? a.orders / a.serves : null;
  return {
    serves: a.serves,
    orders: a.orders,
    orderRate: rate === null ? null : r4(rate),
    ordersPer1000: rate === null ? null : r2(rate * 1000),
    ci: a.serves > 0 ? (wilson(a.orders, a.serves).map(r4) as [number, number]) : null,
    revenuePerServe: a.serves > 0 ? r2(a.revenue / a.serves) : null,
    ordersAny: a.ordersAny,
    claims: a.claims,
  };
}

/**
 * Builds the advertiser's lift report from the two arms' counts. Below the minimum sample the comparison is not
 * computed at all (diff, revenueDiff and relativeLift are null) so no screen can show a premature number.
 */
export function liftReport(coupon: ArmCounts, link: ArmCounts, cfg: LiftConfig = DEFAULT_LIFT_CONFIG): LiftReport {
  const warnings: LiftReport["warnings"] = [];
  if (link.serves < cfg.minServesPerArm || coupon.serves < cfg.minServesPerArm) warnings.push("min_serves_per_arm");
  if (coupon.orders + link.orders < cfg.minOrdersTotal) warnings.push("min_orders_total");
  if (link.orders < cfg.minOrdersControl) warnings.push("min_orders_control");
  const base = {
    arms: { coupon: armOut(coupon), link: armOut(link) },
    warnings,
    limits: LIFT_TEXT.limits(cfg.windowDays),
    minimums: { servesPerArm: cfg.minServesPerArm, ordersTotal: cfg.minOrdersTotal, ordersControl: cfg.minOrdersControl },
  };
  if (warnings.length) {
    const need: string[] = [];
    if (warnings.includes("min_serves_per_arm")) {
      need.push(`at least ${cfg.minServesPerArm.toLocaleString("en-US")} views in each group (now ${coupon.serves.toLocaleString("en-US")} with the coupon, ${link.serves.toLocaleString("en-US")} with the link only)`);
    }
    if (warnings.includes("min_orders_total")) {
      need.push(`at least ${cfg.minOrdersTotal} orders in total (now ${coupon.orders + link.orders})`);
    }
    if (warnings.includes("min_orders_control")) {
      need.push(`at least ${cfg.minOrdersControl} orders from the link-only group (now ${link.orders})`);
    }
    return {
      ...base, status: "not_enough_data", diff: null, revenueDiff: null, relativeLift: null,
      headline: LIFT_TEXT.notEnough,
      message: `We show a result once there are ${need.join(", and ")}. Until then any difference could be chance.`,
    };
  }
  const nd = newcombe(coupon.orders, coupon.serves, link.orders, link.serves, Z_DIFF);
  const rd = revenueDiff(coupon, link, Z_DIFF);
  const diff = { ordersPer1000: r2(nd.d * 1000), ci: [r2(nd.lo * 1000), r2(nd.hi * 1000)] as [number, number] };
  const revenue = { perServe: r2(rd.d), ci: [r2(rd.lo), r2(rd.hi)] as [number, number], clear: rd.lo > 0 || rd.hi < 0 };
  const clear = nd.lo > 0 || nd.hi < 0;
  if (!clear) {
    return {
      ...base, status: "no_clear_difference", diff, revenueDiff: revenue, relativeLift: null,
      headline: LIFT_TEXT.noClear,
      message: `So far the difference is between ${fmt1(diff.ci[0])} and ${fmt1(diff.ci[1])} orders per 1,000 views, which includes no difference at all. The test keeps running.`,
    };
  }
  const relativeLift = link.orders >= cfg.relativeMinControlOrders && link.orders > 0 && coupon.serves > 0
    ? r4((coupon.orders / coupon.serves) / (link.orders / link.serves) - 1)
    : null;
  const message = nd.d > 0
    ? `Your coupon added about ${fmt1(diff.ordersPer1000)} orders per 1,000 views (range ${fmt1(diff.ci[0])} to ${fmt1(diff.ci[1])}).`
    : `Buyers who got only your link ordered more often: about ${fmt1(-diff.ordersPer1000)} fewer orders per 1,000 views with the coupon (range ${fmt1(-diff.ci[1])} to ${fmt1(-diff.ci[0])}).`;
  return {
    ...base, status: "result", diff, revenueDiff: revenue, relativeLift,
    headline: nd.d > 0 ? "Your coupon brings extra orders" : "Your coupon did not bring extra orders",
    message,
  };
}
