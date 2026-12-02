// Shoperks offer selection (SCOPE 7.1, SCOPE_U2 4). Pure module: no I/O, no Deno or Node APIs.
// Input is the JSON returned by the SQL function fn_offer_context(pid) (migration 019, on fn_host_context_u2).
// Runs unchanged under Deno (edge function) and Node 22+ (unit tests, type stripping).
//
// Targeting layer 1 (WP17) is hand-written rules and data only: the founder-edited affinity table, price-band
// thresholds and the 14-day rule. Nothing here is learned or fitted from any merchant's data (SCOPE_U2 1).
// Order of evaluation: hides first (supply, host controls incl. the competitor rule, order level, validity,
// price band); boosts only reorder what survived; the tier key (same-category opt-ins last) sorts before
// the score, so no boost can lift a tier-1 offer above a tier-0 offer.

export type Rule = "allow" | "block";

export interface HostSettings {
  offersEnabled: boolean;
  allowSameCategory: boolean;
  approvalMode: "auto" | "manual";
  maxOffers: number;
}

export interface DealStats {
  serves30d: number;
  claims30d: number;
  claims90d: number;
  redemptions90d: number;
  serves24h: number;
}

export interface Candidate {
  dealId: number;
  brandId: number;
  title: string;
  description: string;
  image: string;
  category: string | null;
  isActive: boolean;
  status: string;
  startTime: string;
  endTime: string;
  validTill: string;
  allocatedCount: number;
  maxAllocations: number;
  minOrderAmount: number;
  codeMode: "shared" | "unique";
  availableCodes: number;
  currency: string | null; // advertiser currency (deal.currency or advertiser shop currency)
  // U2 (fn_host_context_u2). Optional so U1-shaped contexts still evaluate (missing = neutral).
  redeemMinSubtotal?: number | null; // advertiser's discount minimum (Shopify), in `currency`
  discountType?: "percentage" | "fixed_amount" | null;
  discountValue?: number | null;
  validityDays?: number | null; // unique deals: buyer gets validityDays..validityDays+7 days (cohorts, 015)
  liftTest?: boolean;
  liftControlBp?: number;
  brand: {
    id: number;
    name: string;
    tagline: string | null;
    logo: string;
    website: string;
    isActive: boolean;
    reviewStatus: string;
    categories: string[];
    isDemo: boolean;
    shopId: number | null;
    storeIdentifier: string | null;
    advertiserInstalled: boolean; // advertiser shop exists and is not uninstalled (true when shopId is null)
    budgetOk: boolean; // U3 spend cap; always true before U3
    learningConsent?: boolean; // U2: active advertiser_learning_consent (014); read only by redeemTerm()
    // Review U2 H1 (022): live categories plus those of a category change waiting for review. Competitor rules
    // (blocked category, same category, tier) use these, so a pending change can only hide a brand more.
    competitorCategories?: string[];
  };
  stats: DealStats;
}

export interface OfferContext {
  now: string;
  order: { pid: string; shop: string; orderId: string; amount: number | null; currency: string | null } | null;
  host: {
    id: number;
    domain: string;
    uninstalledAt: string | null;
    categories: string[];
    isDevStore: boolean;
    canVerifyOrders?: boolean; // U2: host granted read_orders (unique codes need a verified host order)
  } | null;
  settings: HostSettings | null;
  blockedCategories: string[];
  rules: Record<string, Rule>;
  hostOrder: { totalPrice: number; currency: string; verified?: boolean; state?: "verified" | "cancelled" | "stale" } | null;
  // U2 targeting input (fn_host_context_u2). All optional: missing = defaults below.
  affinity?: Record<string, number>; // brand_category -> max weight over the host's categories (t_category_affinity)
  config?: Partial<Record<"ranking" | "price_band" | "validity", Record<string, unknown>>>; // t_targeting_config
  flags?: Record<string, boolean>; // t_feature_flag
  serveArms?: Record<string, "coupon" | "link">; // lift arms already stored for this order (WP21)
  // No code: /offers is public (guessable pid). Codes go back only through /claim (same contact).
  claimed: ClaimedSummary | null;
  candidates: Candidate[];
}

export interface ClaimedSummary {
  dealId: number;
  title?: string;
  brand?: { name: string; website: string };
  validTill?: string;
}

/** One offer in the GET /offers response (contract: docs/v2/CHANGES_wp17.md, consumed by the portal, WP18). */
export interface OfferOut {
  dealId: number;
  title: string;
  description: string;
  image: string;
  category: string | null;
  validTill: string | null; // U1 key, kept for the current portal: same value as expiresAt
  expiresAt: string | null; // ISO time the code stops working: current cohort end (unique) or valid_till (shared)
  validityDays: number | null; // unique deals: "use within validityDays+ days"; null for legacy shared codes
  discount: {
    type: "percentage" | "fixed_amount" | null;
    value: number | null; // 10 = 10% or 10.00 in `currency`
    minSubtotal: number; // advertiser's minimum spend, 0 = none
    currency: string | null; // advertiser currency (unit of value for fixed_amount and of minSubtotal)
  };
  mode: "coupon" | "link"; // "link" = lift-test control serve: brand with a link, no coupon (WP21)
  shopUrl?: string; // link arm only: website + sp token (added by handleOffers from fn_record_serves_v2)
  brand: { id: number; name: string; tagline: string | null; logo: string; website: string };
}

/** Why a deal ranked where it did (diagnostics for tests and logs; never sent to buyers). */
export interface ScoreFactors {
  claimRate: number;
  redeemTerm: number;
  affinityWeight: number;
  affinity: number;
  price: number;
  interest: number;
  rotation: number;
}

export interface SelectionResult {
  reason: null | "host_unknown" | "host_disabled" | "host_no_category" | "no_eligible";
  hostShopId: number | null;
  offers: OfferOut[];
  claimed: ClaimedSummary | null;
  // debug/diagnostics: why each excluded deal was dropped (not returned to buyers)
  excluded: Record<string, string>;
  // debug/diagnostics: every eligible deal in rank order with its tier, score and factors
  ranking: { dealId: number; brandId: number; tier: 0 | 1; score: number; factors: ScoreFactors }[];
  /** Review U2 M2: offers of this order kept out of the lift test (shown as coupons, not counted in either arm). */
  liftExcluded?: number[];
  /**
   * Re-review R2: stored link serves turned into claimable (excluded) coupons because nothing else of the order can be
   * claimed any more; handleOffers releases them in SQL (fn_serve_release_link) before recording serves.
   */
  releaseLinks?: number[];
}

export const DEFAULT_SETTINGS: HostSettings = {
  offersEnabled: true,
  allowSameCategory: false,
  approvalMode: "auto",
  maxOffers: 5, // admin UI range 1 to 5; matches the t_host_settings default (migration 002)
};

export const EXPLORATION_SERVES = 200;
export const EXPLORATION_FLOOR = 0.05;
const DAY_MS = 24 * 3600 * 1000;

/**
 * Kept for call-site compatibility only. Since U2 the redemption term is the per-brand rule in redeemTerm()
 * (SCOPE_U2 4.4) and this object is ignored.
 * @deprecated
 */
export interface ScoreOptions {
  useRedeemRate?: boolean;
}
/** @deprecated see ScoreOptions */
export const U1_SCORE: ScoreOptions = {};

// ---------------------------------------------------------------------------------------------
// Targeting config (t_targeting_config + t_feature_flag, migration 013). Founder-editable numbers;
// anything missing or out of range falls back to these defaults (a bad edit never breaks /offers).
// ---------------------------------------------------------------------------------------------

export interface Targeting {
  flags: {
    affinity: boolean; // targeting_affinity
    priceBand: boolean; // targeting_price_band
    performanceTerms: boolean; // ranking_performance_terms (claim-rate term; off = static ranking)
    advertiserLearning: boolean; // advertiser_learning (consent-gated redemption term, WP20)
    liftTest: boolean; // lift_test (coupon lift test, WP21); off = every new serve is "coupon"
  };
  ranking: { affinityStep: number; affinityMaxWeight: number; redeemNeutral: number; interestBoost: number };
  priceBand: { fullUpto: number; midUpto: number; midFactor: number; lowUpto: number; lowFactor: number };
  validity: { minDaysLeftToServe: number };
}

/** Same values as the 013 seeds. */
export const DEFAULT_TARGETING: Targeting = {
  flags: { affinity: true, priceBand: true, performanceTerms: true, advertiserLearning: true, liftTest: false },
  ranking: { affinityStep: 0.15, affinityMaxWeight: 3, redeemNeutral: 0.25, interestBoost: 1.25 },
  priceBand: { fullUpto: 1.5, midUpto: 3, midFactor: 0.75, lowUpto: 6, lowFactor: 0.5 },
  validity: { minDaysLeftToServe: 14 },
};

function num(v: unknown, def: number, min: number, max: number): number {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) && n >= min && n <= max ? n : def;
}

/** Resolves flags and numbers from the context (missing flag key = 013 default, invalid number = default). */
export function targetingFrom(ctx: Pick<OfferContext, "config" | "flags"> | null | undefined): Targeting {
  const D = DEFAULT_TARGETING;
  const f = ctx?.flags ?? {};
  const flag = (k: string, def: boolean) => (typeof f[k] === "boolean" ? f[k] : def);
  const r = (ctx?.config?.ranking ?? {}) as Record<string, unknown>;
  const p = (ctx?.config?.price_band ?? {}) as Record<string, unknown>;
  const v = (ctx?.config?.validity ?? {}) as Record<string, unknown>;
  let priceBand = {
    fullUpto: num(p.full_upto, D.priceBand.fullUpto, 0, 1000),
    midUpto: num(p.mid_upto, D.priceBand.midUpto, 0, 1000),
    midFactor: num(p.mid_factor, D.priceBand.midFactor, 0.01, 1),
    lowUpto: num(p.low_upto, D.priceBand.lowUpto, 0, 1000),
    lowFactor: num(p.low_factor, D.priceBand.lowFactor, 0.01, 1),
  };
  // Bands must be ordered; otherwise use the default table as a whole.
  if (!(priceBand.fullUpto <= priceBand.midUpto && priceBand.midUpto <= priceBand.lowUpto)) priceBand = { ...D.priceBand };
  return {
    flags: {
      affinity: flag("targeting_affinity", D.flags.affinity),
      priceBand: flag("targeting_price_band", D.flags.priceBand),
      performanceTerms: flag("ranking_performance_terms", D.flags.performanceTerms),
      advertiserLearning: flag("advertiser_learning", D.flags.advertiserLearning),
      liftTest: flag("lift_test", D.flags.liftTest),
    },
    ranking: {
      affinityStep: num(r.affinity_step, D.ranking.affinityStep, 0, 1),
      affinityMaxWeight: num(r.affinity_max_weight, D.ranking.affinityMaxWeight, 0, 3),
      redeemNeutral: num(r.redeem_neutral, D.ranking.redeemNeutral, 0.01, 1),
      interestBoost: num(r.interest_boost, D.ranking.interestBoost, 1, 2),
    },
    priceBand,
    validity: { minDaysLeftToServe: Math.round(num(v.min_days_left_to_serve, D.validity.minDaysLeftToServe, 1, 60)) },
  };
}

// FNV-1a 32-bit over UTF-8. Deterministic per (pid, deal) for the +/-15% rotation.
export function hash32(s: string): number {
  const bytes = new TextEncoder().encode(s);
  let h = 0x811c9dc5;
  for (const b of bytes) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function intersects(a: string[] | null | undefined, b: string[] | null | undefined): boolean {
  if (!a || !b || !a.length || !b.length) return false;
  const set = new Set(b);
  return a.some((x) => set.has(x));
}

/**
 * A usable category list: a non-empty array of non-empty strings. Anything else (null, [], or an
 * array holding a NULL or a non-string) counts as "no category": such a brand is never served and
 * such a host sees no offers, because the competitor rule cannot be proven for it (review M1).
 */
export function hasValidCategories(a: unknown): a is string[] {
  return Array.isArray(a) && a.length > 0 && a.every((x) => typeof x === "string" && x.length > 0);
}

/** Strips a claim summary down to what /offers may show (never a code). */
export function publicClaimed(c: (ClaimedSummary & { code?: unknown }) | null | undefined): ClaimedSummary | null {
  if (!c) return null;
  const out: ClaimedSummary = { dealId: Number(c.dealId) };
  if (c.title !== undefined) out.title = c.title;
  if (c.brand !== undefined) out.brand = c.brand;
  if (c.validTill !== undefined) out.validTill = c.validTill;
  return out;
}

export function effectiveSettings(s: Partial<HostSettings> | null | undefined): HostSettings {
  const out = { ...DEFAULT_SETTINGS, ...(s ?? {}) };
  out.maxOffers = Math.min(Math.max(Number(out.maxOffers) || DEFAULT_SETTINGS.maxOffers, 1), 12);
  return out;
}

export function orderAmount(ctx: OfferContext): { amount: number | null; currency: string | null } {
  // Verified host order (webhook / JIT lookup) first; URL values second.
  if (ctx.hostOrder) {
    const t = Number(ctx.hostOrder.totalPrice);
    return {
      amount: Number.isFinite(t) && t >= 0 ? t : null,
      currency: ctx.hostOrder.currency ? String(ctx.hostOrder.currency).toUpperCase() : null,
    };
  }
  const a = ctx.order?.amount;
  return {
    amount: a === null || a === undefined || !(Number(a) > 0) ? null : Number(a),
    currency: ctx.order?.currency ? String(ctx.order.currency).toUpperCase() : null,
  };
}

/**
 * Eligibility of one candidate deal for this host/order. Returns null if eligible, else a reason code.
 * Also returns the tier (1 = same category, opted in, always ranked last). SCOPE_U2 4.4 order:
 *   1. supply rules (+ no_codes for a unique deal without a live cohort, host_unverifiable)
 *   2. host controls (brandRuleReason): the competitor rule ALWAYS wins, before any targeting
 *   3. order level: currency_mismatch, below_min_order
 *   4. validity: fewer than validity.min_days_left_to_serve (14) days left -> valid_till_soon
 *   5. price band: r = redeemMinSubtotal / order amount > price_band.low_upto -> price_band
 * Boosts (affinity, price factor) never appear here: they cannot un-hide anything.
 */
export function evaluateDeal(
  d: Candidate,
  ctx: OfferContext,
  settings: HostSettings,
  t: Targeting = targetingFrom(ctx),
): { reason: string | null; tier: 0 | 1 } {
  const host = ctx.host!;
  const now = Date.parse(ctx.now);
  const b = d.brand;
  const { amount, currency } = orderAmount(ctx);
  const no = (reason: string) => ({ reason, tier: 0 as const });

  // 1. Supply-side rules (candidates in 7.1)
  if (d.status !== "live" || !d.isActive) return no("not_live");
  if (!b.isActive) return no("brand_inactive");
  if (b.reviewStatus !== "approved") return no("brand_not_approved");
  if (Date.parse(d.startTime) > now) return no("not_started");
  if (Date.parse(d.endTime) <= now) return no("ended");
  if (Number(d.allocatedCount) >= Number(d.maxAllocations)) return no("sold_out");
  // Unique codes: stock and expiry are those of the current cohort; no live cohort = validTill null.
  if (d.codeMode === "unique" && (d.validTill == null || !(Number(d.availableCodes) > 0))) return no("no_codes");
  // Unique codes are issued only for webhook-verified host orders, which need read_orders on the host.
  if (d.codeMode === "unique" && host.canVerifyOrders !== true) return no("host_unverifiable");
  if (b.shopId !== null && b.shopId === host.id) return no("own_brand");
  if (b.storeIdentifier && b.storeIdentifier.toLowerCase() === host.domain.toLowerCase()) return no("own_brand");
  if (b.shopId !== null && !b.advertiserInstalled) return no("advertiser_uninstalled");
  if (!b.budgetOk) return no("budget");
  if (b.isDemo && !host.isDevStore) return no("demo");
  if (!/^https:\/\//.test(b.website || "")) return no("no_website"); // v1 rule: CTA must be a real https store

  // 2. Host controls (brand level; shared with the merchant dashboard, see hostBrandList)
  const ruleReason = brandRuleReason(b, ctx, settings);
  if (ruleReason) return no(ruleReason);
  // 3. Order level
  if (d.currency && currency && d.currency.toUpperCase() !== currency) return no("currency_mismatch");
  if (amount !== null && Number(d.minOrderAmount) > amount) return no("below_min_order");
  // 4. Validity: the buyer always gets at least min_days_left_to_serve days (all deals, legacy shared too).
  const until = d.validTill == null ? NaN : Date.parse(d.validTill);
  if (!Number.isFinite(until) || until - now < t.validity.minDaysLeftToServe * DAY_MS) return no("valid_till_soon");
  // 5. Price band
  if (priceBandFit(d, ctx, t).hide) return no("price_band");
  return { reason: null, tier: intersects(competitorCategories(b), host.categories) ? 1 : 0 };
}

/**
 * Price-band fit (SCOPE_U2 4.2). r = advertiser minimum spend / host order amount, only when the minimum is
 * set, the amount is known (verified host order first, URL amount second) and both currencies are known and
 * equal. r <= full_upto: 1.0; <= mid_upto: mid_factor; <= low_upto: low_factor; above: hidden.
 * Flag targeting_price_band off: always { factor 1, hide false }.
 */
export function priceBandFit(
  d: Pick<Candidate, "redeemMinSubtotal" | "currency">,
  ctx: OfferContext,
  t: Targeting = targetingFrom(ctx),
): { r: number | null; factor: number; hide: boolean } {
  const neutral = { r: null, factor: 1, hide: false };
  if (!t.flags.priceBand) return neutral;
  const min = Number(d.redeemMinSubtotal ?? 0);
  if (!(min > 0)) return neutral;
  const { amount, currency } = orderAmount(ctx);
  if (amount === null || !(amount > 0) || !currency || !d.currency || d.currency.toUpperCase() !== currency) return neutral;
  const r = min / amount;
  const pb = t.priceBand;
  if (r <= pb.fullUpto) return { r, factor: 1, hide: false };
  if (r <= pb.midUpto) return { r, factor: pb.midFactor, hide: false };
  if (r <= pb.lowUpto) return { r, factor: pb.lowFactor, hide: false };
  return { r, factor: 0, hide: true };
}

/** Affinity weight w = max over the brand's categories of the host's affinity map (0..affinity_max_weight). */
export function affinityWeight(d: Pick<Candidate, "brand">, ctx: Pick<OfferContext, "affinity">, t: Targeting): number {
  const map = ctx.affinity ?? {};
  let w = 0;
  for (const c of hasValidCategories(d.brand.categories) ? d.brand.categories : []) {
    const x = Number(map[c]);
    if (Number.isFinite(x) && x > w) w = x;
  }
  return Math.min(w, t.ranking.affinityMaxWeight);
}

/** affinityFactor = 1 + affinity_step * w (1.00 to 1.45 with the defaults); 1 when the flag is off. */
export function affinityFactor(d: Pick<Candidate, "brand">, ctx: Pick<OfferContext, "affinity">, t: Targeting): number {
  return t.flags.affinity ? 1 + t.ranking.affinityStep * affinityWeight(d, ctx, t) : 1;
}

/**
 * Prior of the per-brand redemption term (SCOPE_U2 4.4, 6.1). Hand-set constants, never fitted or tuned on any
 * data: 1 pseudo-redemption in 4 pseudo-claims, so an offer with no results gets 1/4 = 0.25, the same as the
 * neutral value every non-consenting advertiser gets (no penalty, no boost for having no data).
 */
export const REDEEM_PRIOR = { redemptions: 1, claims: 4 } as const;

/**
 * Per-brand redemption term (SCOPE_U2 4.4 and 6.1, WP20). Consent-gated, explainable, per offer:
 *
 *   flag advertiser_learning AND this brand's advertiser has an active advertiser_learning_consent
 *     ? (redemptions90d + 1) / (claims90d + 4)    -- smoothed redemption rate of THIS offer only
 *     : ranking.redeem_neutral (0.25)            -- same as a brand-new offer; never a penalty
 *
 * Shopify API Terms 2.3.24 (docs/v2/TARGETING.md section 7): this is a fixed formula with hand-set constants
 * evaluated at request time; nothing is trained, fitted or stored. It reads only this deal's own `stats` (its
 * advertiser's own redemption results) and its brand's `learningConsent` (fn_legal_active, live on every request,
 * so a revoke applies to the very next /offers). It never reads another deal, brand or merchant, and it runs only
 * for deals that already passed every hide (competitor rule included), so it can reorder, never un-hide.
 * Contract: pure; returns a number in (0, 1].
 */
export function redeemTerm(d: Candidate, t: Targeting): number {
  if (!(t.flags.advertiserLearning && d.brand?.learningConsent === true)) return t.ranking.redeemNeutral;
  const s = d.stats;
  const claims = nonNeg(s?.claims90d);
  // A redemption without a claim in the same window cannot happen; clamping keeps the term in (0, 1] anyway.
  const redemptions = Math.min(nonNeg(s?.redemptions90d), claims);
  return (redemptions + REDEEM_PRIOR.redemptions) / (claims + REDEEM_PRIOR.claims);
}

function nonNeg(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

// ---------------------------------------------------------------------------------------------
// Coupon lift test (SCOPE_U2 7.3, WP21). Randomised measurement, not learning: the arm of a serve is a fixed
// hash of (pid, deal), the same in every request, and it never looks at any merchant's results.
// ---------------------------------------------------------------------------------------------

export type Arm = "coupon" | "link";
export const LIFT_BUCKETS = 10_000;
/** Same bound as the t_partner_deal.lift_control_bp CHECK (0..2000 basis points, default 500 = 5%). */
export const LIFT_MAX_CONTROL_BP = 2_000;

/** bucket = hash32("lift:" + pid + ":" + dealId) mod 10000 (FNV-1a 32-bit over UTF-8). */
export function liftBucket(pid: string, dealId: number | string): number {
  return hash32(`lift:${pid}:${dealId}`) % LIFT_BUCKETS;
}

/** The deal's control share in basis points, clamped to 0..2000 (missing or invalid = 0: no control arm). */
export function liftControlBp(d: Pick<Candidate, "liftControlBp">): number {
  const n = Number(d.liftControlBp);
  return Number.isFinite(n) ? Math.min(Math.max(Math.floor(n), 0), LIFT_MAX_CONTROL_BP) : 0;
}

/**
 * Arm of a NEW serve: "link" when the deal is in the test (advertiser kept liftTest on), flag lift_test is on and
 * the bucket falls under the deal's control share; otherwise "coupon".
 */
export function assignArm(pid: string, d: Pick<Candidate, "dealId" | "liftTest" | "liftControlBp">, t: Targeting): Arm {
  return t.flags.liftTest && d.liftTest === true && liftBucket(pid, d.dealId) < liftControlBp(d) ? "link" : "coupon";
}

/** The arm stored at this order's first serve of the deal (t_offer_serve.arm), if any. */
export function storedArm(ctx: Pick<OfferContext, "serveArms">, dealId: number): Arm | null {
  const a = ctx.serveArms?.[String(dealId)];
  return a === "coupon" || a === "link" ? a : null;
}

/**
 * Arm for this order and deal: the stored arm always wins (an order never switches arm, even if the advertiser
 * changes the share or the flag is turned off later); otherwise the deterministic assignment.
 */
export function armFor(ctx: OfferContext, d: Candidate, t: Targeting = targetingFrom(ctx)): Arm {
  return storedArm(ctx, d.dealId) ?? assignArm(ctx.order?.pid ?? "", d, t);
}

/**
 * Arms for the offers one order is shown, in rank order (review U2 M2). The banner promises one offer to claim, so the
 * lift test may never leave an order with nothing claimable:
 *   - a stored arm always wins (an order never switches arm);
 *   - if the order has an offer that is surely a coupon (not in the test, or stored as coupon), every other offer
 *     follows its own assignment;
 *   - otherwise the best-ranked offer that is in the test is shown as a coupon and marked excluded (counted in
 *     neither arm by fn_lift_counts); the others follow their own assignment.
 * Whether an offer is in the test depends on the offers' test settings and ranks only, never on any lift bucket, so
 * among included serves the arm is exactly the deal's own randomised assignment (control share unchanged). A lone
 * offer is therefore never in the test.
 */
export function orderArms(
  ctx: Pick<OfferContext, "serveArms" | "order">, deals: Candidate[], t: Targeting,
): { arms: Map<number, Arm>; excluded: Set<number> } {
  const pid = ctx.order?.pid ?? "";
  const arms = new Map<number, Arm>();
  const excluded = new Set<number>();
  const inTest = (d: Candidate) => t.flags.liftTest && d.liftTest === true && liftControlBp(d) > 0;
  const stored = deals.map((d) => storedArm(ctx, d.dealId));
  const sureCoupon = deals.some((d, i) => stored[i] === "coupon" || (!stored[i] && !inTest(d)));
  const anchor = sureCoupon ? -1 : deals.findIndex((d, i) => !stored[i] && inTest(d));
  deals.forEach((d, i) => {
    if (stored[i]) arms.set(d.dealId, stored[i]!);
    else if (!inTest(d)) arms.set(d.dealId, "coupon");
    else if (i === anchor) {
      arms.set(d.dealId, "coupon");
      excluded.add(d.dealId);
    } else arms.set(d.dealId, assignArm(pid, d, t));
  });
  return { arms, excluded };
}

/** Buyer interests (Update 3, flag buyer_personalisation). Always 1 in U2. */
export function interestFactor(_d: Candidate, _ctx: OfferContext, _t: Targeting): number {
  return 1;
}

/**
 * Host controls that apply to a whole brand (block, approval mode, hidden kinds of shops,
 * competitor rule, uncategorised). Used by evaluateDeal (buyers) and hostBrandList (merchant),
 * so the dashboard and /offers can never disagree.
 */
/** Categories the competitor rules use: live plus pending (022), never fewer than the live ones. */
export function competitorCategories(b: Pick<Candidate["brand"], "categories" | "competitorCategories">): string[] {
  const live = b.categories ?? [];
  const pending = Array.isArray(b.competitorCategories) ? b.competitorCategories : [];
  return pending.length ? [...new Set([...live, ...pending])] : live;
}

export function brandRuleReason(
  b: Pick<Candidate["brand"], "id" | "categories" | "competitorCategories">,
  ctx: Pick<OfferContext, "rules" | "blockedCategories" | "host">,
  settings: HostSettings,
): null | "blocked_brand" | "not_approved" | "blocked_category" | "same_category" | "uncategorised" {
  const rule = ctx.rules?.[String(b.id)] ?? null;
  if (rule === "block") return "blocked_brand";
  if (settings.approvalMode === "manual" && rule !== "allow") return "not_approved";
  // Before the overlap checks: a list with a NULL or non-string element can never "intersect", so it
  // would otherwise slip past the competitor rule (review M1).
  if (!hasValidCategories(b.categories)) return "uncategorised";
  const cats = competitorCategories(b);
  if (!hasValidCategories(cats)) return "uncategorised";
  if (intersects(cats, ctx.blockedCategories)) return "blocked_category";
  if (intersects(cats, ctx.host?.categories) && !settings.allowSameCategory) return "same_category";
  return null;
}

/**
 * U2 score (SCOPE_U2 4.4). A fixed, hand-written formula evaluated at request time; nothing is fitted.
 *   claimRate := flag ranking_performance_terms ? (claims30d + 1) / (serves30d + 20) : 0.05
 *   base      := claimRate * (0.5 + redeemTerm); exploration floor 0.05 * (0.5 + redeemTerm) under 200 serves
 *   base      *= affinityFactor * priceFactor * interestFactor
 *   score     := base * (0.85 + 0.30 * u(pid, deal))      deterministic rotation (fairness)
 * Only call it for deals evaluateDeal() let through.
 */
export function scoreDeal(d: Candidate, ctx: OfferContext, pid: string, t: Targeting = targetingFrom(ctx)): { score: number; factors: ScoreFactors } {
  const s = d.stats ?? { serves30d: 0, claims30d: 0, claims90d: 0, redemptions90d: 0, serves24h: 0 };
  const claimRate = t.flags.performanceTerms ? (Number(s.claims30d) + 1) / (Number(s.serves30d) + 20) : EXPLORATION_FLOOR;
  const redeem = redeemTerm(d, t);
  let base = claimRate * (0.5 + redeem);
  if (Number(s.serves30d) < EXPLORATION_SERVES) base = Math.max(base, EXPLORATION_FLOOR * (0.5 + redeem));
  const w = affinityWeight(d, ctx, t);
  const affinity = affinityFactor(d, ctx, t);
  const price = priceBandFit(d, ctx, t).factor;
  const interest = interestFactor(d, ctx, t);
  const rotation = 0.85 + 0.3 * (hash32(`${pid}:${d.dealId}`) / 2 ** 32);
  return {
    score: base * affinity * price * interest * rotation,
    factors: { claimRate, redeemTerm: redeem, affinityWeight: w, affinity, price, interest, rotation },
  };
}

/** Score without host context (no affinity, no price band): U2 formula with default flags. */
export function score(d: Candidate, pid: string, _opts: ScoreOptions = U1_SCORE): number {
  const ctx = { now: "", order: null, host: null, settings: null, blockedCategories: [], rules: {}, hostOrder: null,
    claimed: null, candidates: [] } as OfferContext;
  return scoreDeal(d, ctx, pid, DEFAULT_TARGETING).score;
}

function toOut(d: Candidate, arm: Arm = "coupon"): OfferOut {
  const expiresAt = d.validTill ?? null;
  const value = d.discountValue === null || d.discountValue === undefined ? null : Number(d.discountValue);
  return {
    dealId: d.dealId,
    title: d.title,
    description: d.description,
    image: d.image,
    category: d.category,
    validTill: expiresAt,
    expiresAt,
    validityDays: d.codeMode === "unique" && d.validityDays != null ? Number(d.validityDays) : null,
    discount: {
      type: d.discountType ?? null,
      value: Number.isFinite(value) ? value : null,
      minSubtotal: Number(d.redeemMinSubtotal ?? 0) || 0,
      currency: d.currency ? d.currency.toUpperCase() : null,
    },
    // Link arm: the handler adds shopUrl (website + sp token) once fn_record_serves_v2 has returned the token.
    mode: arm,
    brand: { id: d.brand.id, name: d.brand.name, tagline: d.brand.tagline, logo: d.brand.logo, website: d.brand.website },
  };
}

/** Full 7.1 pipeline: host checks, eligibility, ranking, brand dedupe, max_offers. */
export function selectOffers(ctx: OfferContext, _opts: ScoreOptions = U1_SCORE, limit?: number): SelectionResult {
  const pid = ctx.order?.pid ?? "";
  const empty = (reason: SelectionResult["reason"], hostShopId: number | null = null): SelectionResult => ({
    reason, hostShopId, offers: [], claimed: publicClaimed(ctx.claimed), excluded: {}, ranking: [],
  });
  if (!ctx.order || !ctx.host || ctx.host.uninstalledAt) return empty("host_unknown");
  const settings = effectiveSettings(ctx.settings);
  if (!settings.offersEnabled) return empty("host_disabled", ctx.host.id);
  // Competitor safety first: without the host's categories we cannot prove a brand is not a competitor.
  if (!hasValidCategories(ctx.host.categories)) return empty("host_no_category", ctx.host.id);

  const t = targetingFrom(ctx);
  const excluded: Record<string, string> = {};
  const ranked: { d: Candidate; tier: 0 | 1; score: number; factors: ScoreFactors }[] = [];
  for (const d of ctx.candidates ?? []) {
    const { reason, tier } = evaluateDeal(d, ctx, settings, t);
    if (reason) {
      excluded[String(d.dealId)] = reason;
      continue;
    }
    ranked.push({ d, tier, ...scoreDeal(d, ctx, pid, t) });
  }
  ranked.sort((a, b) =>
    a.tier - b.tier ||
    b.score - a.score ||
    Number(a.d.stats?.serves24h ?? 0) - Number(b.d.stats?.serves24h ?? 0) ||
    a.d.dealId - b.d.dealId
  );
  const seenBrands = new Set<number>();
  const take = Math.min(settings.maxOffers, limit && limit > 0 ? limit : 12);
  const chosen: Candidate[] = [];
  for (const r of ranked) {
    if (seenBrands.has(r.d.brandId)) {
      excluded[String(r.d.dealId)] = "brand_dedupe";
      continue;
    }
    seenBrands.add(r.d.brandId);
    if (chosen.length < take) chosen.push(r.d);
    else excluded[String(r.d.dealId)] = "max_offers";
  }
  const { arms, excluded: liftExcluded } = orderArms(ctx, chosen, t);
  // Re-review R2: if only stored link serves are left (the coupon offer sold out or ended since), the best-ranked one
  // becomes a claimable coupon, excluded from the lift counts. The banner's promise wins over the measurement.
  const releaseLinks: number[] = [];
  if (chosen.length && !chosen.some((d) => (arms.get(d.dealId) ?? "coupon") === "coupon")) {
    const d = chosen[0];
    arms.set(d.dealId, "coupon");
    liftExcluded.add(d.dealId);
    releaseLinks.push(d.dealId);
  }
  const offers = chosen.map((d) => toOut(d, arms.get(d.dealId) ?? "coupon"));
  return {
    reason: offers.length ? null : "no_eligible",
    hostShopId: ctx.host.id,
    offers,
    claimed: publicClaimed(ctx.claimed),
    excluded,
    ranking: ranked.map((r) => ({ dealId: r.d.dealId, brandId: r.d.brandId, tier: r.tier, score: r.score, factors: r.factors })),
    liftExcluded: [...liftExcluded],
    releaseLinks,
  };
}

/** Claim-time re-check of a single deal (7.2). */
export function isDealClaimable(ctx: OfferContext, dealId: number): { ok: boolean; reason: string | null } {
  if (!ctx.order || !ctx.host || ctx.host.uninstalledAt) return { ok: false, reason: "host_unknown" };
  const settings = effectiveSettings(ctx.settings);
  if (!settings.offersEnabled) return { ok: false, reason: "host_disabled" };
  if (!hasValidCategories(ctx.host.categories)) return { ok: false, reason: "host_no_category" };
  const d = (ctx.candidates ?? []).find((c) => c.dealId === dealId);
  if (!d) return { ok: false, reason: "not_candidate" };
  const t = targetingFrom(ctx);
  const { reason } = evaluateDeal(d, ctx, settings, t);
  if (reason) return { ok: false, reason };
  // Lift test link arm (SCOPE_U2 7.3): never claimable, also when the claim arrives before /offers stored the
  // arm (the assignment is deterministic, so the claim sees the arm the serve would get: the order's arms as
  // selectOffers gives them, review U2 M2; a deal outside the offered set falls back to its own assignment).
  // A stored link released by re-review R2 (nothing else left to claim) is claimable: selectOffers decides first.
  const arm = selectOffers(ctx).offers.find((o) => o.dealId === dealId)?.mode ?? storedArm(ctx, d.dealId) ?? armFor(ctx, d, t);
  if (arm === "link") return { ok: false, reason: "lift_link" };
  return { ok: true, reason: null };
}

// ---------------------------------------------------------------------------------------------
// Merchant dashboard view (GET /api/admin/host/brands). Same rules as /offers, brand level.
// ---------------------------------------------------------------------------------------------

/** Reason codes the admin UI understands (docs/v2/ui/README.md, contract item 6), plus extras it shows generically. */
export type BrandHiddenReason =
  | "blocked" | "needs_ok" | "category_blocked" | "same_category" | "no_category"
  | "host_no_category" | "currency_mismatch" | "no_live_offer";

const UI_REASON: Record<string, BrandHiddenReason> = {
  blocked_brand: "blocked",
  not_approved: "needs_ok",
  blocked_category: "category_blocked",
  same_category: "same_category",
  uncategorised: "no_category",
};

/** Brand info for brands that have a host rule but no live deal right now (so they can still be unblocked). */
export type RuleBrand = Candidate["brand"];

export interface HostBrandContext extends OfferContext {
  ruleBrands?: RuleBrand[];
}

export interface HostBrandView {
  brandId: string;
  name: string;
  logo: string | null;
  tagline: string;
  categories: string[];
  sameCategory: boolean;
  rule: Rule | null;
  visible: boolean;
  reason?: BrandHiddenReason;
}

/** Brands this host must never see in its list (not a rule the merchant controls, or private to Shoperks). */
export function brandListable(b: Candidate["brand"], host: NonNullable<OfferContext["host"]>): boolean {
  if (!b.isActive || b.reviewStatus !== "approved") return false;
  if (b.shopId !== null && b.shopId === host.id) return false;
  if (b.storeIdentifier && b.storeIdentifier.toLowerCase() === host.domain.toLowerCase()) return false;
  if (b.shopId !== null && !b.advertiserInstalled) return false;
  if (b.isDemo && !host.isDevStore) return false;
  return true;
}

/**
 * One row per partner brand with visible = "a buyer's order on this store would be offered this brand"
 * (given an order in the host's own currency, amount unknown, before max_offers and ranking).
 * The context must carry order.currency = host shop currency and order.amount = null (fn_host_brand_context).
 * The master on/off switch is host level and NOT folded into each row (the UI shows it separately);
 * a host with no categories gets visible=false everywhere (reason host_no_category), exactly like /offers.
 */
export function hostBrandList(input: HostBrandContext): HostBrandView[] {
  // A typical order: amount unknown, so min-order and price-band rules never apply here (same as /offers
  // for an order with no amount). Forced here so a caller cannot make the two views disagree.
  const ctx: HostBrandContext = { ...input, hostOrder: null, order: input.order ? { ...input.order, amount: null } : input.order };
  const host = ctx.host;
  if (!host || host.uninstalledAt) return [];
  const settings = effectiveSettings(ctx.settings);
  const t = targetingFrom(ctx);
  const noCategory = !hasValidCategories(host.categories);
  const byBrand = new Map<number, { brand: Candidate["brand"]; deals: Candidate[] }>();
  for (const d of ctx.candidates ?? []) {
    const e = byBrand.get(d.brand.id) ?? { brand: d.brand, deals: [] };
    e.deals.push(d);
    byBrand.set(d.brand.id, e);
  }
  for (const b of ctx.ruleBrands ?? []) if (!byBrand.has(b.id)) byBrand.set(b.id, { brand: b, deals: [] });

  const out: HostBrandView[] = [];
  for (const { brand: b, deals } of byBrand.values()) {
    if (!brandListable(b, host)) continue;
    const rule = ctx.rules?.[String(b.id)] ?? null;
    const reasons = deals.map((d) => evaluateDeal(d, ctx, settings, t).reason);
    const eligible = !noCategory && reasons.some((r) => r === null);
    let reason: BrandHiddenReason | undefined;
    if (!eligible) {
      const ruleReason = brandRuleReason(b, ctx, settings);
      if (noCategory) reason = "host_no_category";
      else if (ruleReason) reason = UI_REASON[ruleReason];
      else if (reasons.includes("currency_mismatch")) reason = "currency_mismatch";
      else reason = "no_live_offer";
    }
    out.push({
      brandId: String(b.id),
      name: b.name,
      logo: b.logo || null,
      tagline: b.tagline ?? "",
      categories: b.categories ?? [],
      sameCategory: intersects(competitorCategories(b), host.categories),
      rule,
      visible: eligible,
      ...(reason ? { reason } : {}),
    });
  }
  // Showing first, then by name (stable for the UI list).
  return out.sort((a, b) => Number(b.visible) - Number(a.visible) || a.name.localeCompare(b.name) || a.brandId.localeCompare(b.brandId));
}
