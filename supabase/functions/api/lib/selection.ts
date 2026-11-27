// Shoperks offer selection (SCOPE 7.1). Pure module: no I/O, no Deno or Node APIs.
// Input is the JSON returned by the SQL function fn_offer_context(pid) (010_metrics_rollup_offer_engine.sql).
// Runs unchanged under Deno (edge function) and Node 22+ (unit tests, type stripping).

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
  } | null;
  settings: HostSettings | null;
  blockedCategories: string[];
  rules: Record<string, Rule>;
  hostOrder: { totalPrice: number; currency: string } | null;
  claimed: { dealId: number; code: string | null } | null;
  candidates: Candidate[];
}

export interface OfferOut {
  dealId: number;
  title: string;
  description: string;
  image: string;
  category: string | null;
  validTill: string;
  brand: { id: number; name: string; tagline: string | null; logo: string; website: string };
}

export interface SelectionResult {
  reason: null | "host_unknown" | "host_disabled" | "host_no_category" | "no_eligible";
  hostShopId: number | null;
  offers: OfferOut[];
  claimed: { dealId: number; code: string | null } | null;
  // debug/diagnostics: why each excluded deal was dropped (not returned to buyers)
  excluded: Record<string, string>;
}

export const DEFAULT_SETTINGS: HostSettings = {
  offersEnabled: true,
  allowSameCategory: false,
  approvalMode: "auto",
  maxOffers: 5, // admin UI range 1 to 5; matches the t_host_settings default (migration 002)
};

export const MIN_VALIDITY_MS = 3 * 24 * 3600 * 1000; // buyer must have 3 days to use the coupon
export const EXPLORATION_SERVES = 200;
export const EXPLORATION_FLOOR = 0.05;

export interface ScoreOptions {
  useRedeemRate: boolean; // U2+: include redemption rate; U1 uses redeemRate = 1
}
export const U1_SCORE: ScoreOptions = { useRedeemRate: false };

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

export function effectiveSettings(s: Partial<HostSettings> | null | undefined): HostSettings {
  const out = { ...DEFAULT_SETTINGS, ...(s ?? {}) };
  out.maxOffers = Math.min(Math.max(Number(out.maxOffers) || DEFAULT_SETTINGS.maxOffers, 1), 12);
  return out;
}

export function orderAmount(ctx: OfferContext): { amount: number | null; currency: string | null } {
  if (ctx.hostOrder) return { amount: Number(ctx.hostOrder.totalPrice), currency: ctx.hostOrder.currency };
  const a = ctx.order?.amount;
  return {
    amount: a === null || a === undefined || !(Number(a) > 0) ? null : Number(a),
    currency: ctx.order?.currency ? String(ctx.order.currency).toUpperCase() : null,
  };
}

/**
 * Eligibility of one candidate deal for this host/order. Returns null if eligible, else a reason code.
 * Also returns the tier (1 = same category, opted in, always ranked last).
 */
export function evaluateDeal(
  d: Candidate,
  ctx: OfferContext,
  settings: HostSettings,
): { reason: string | null; tier: 0 | 1 } {
  const host = ctx.host!;
  const now = Date.parse(ctx.now);
  const b = d.brand;
  const { amount, currency } = orderAmount(ctx);
  const no = (reason: string) => ({ reason, tier: 0 as const });

  // Supply-side rules (candidates in 7.1)
  if (d.status !== "live" || !d.isActive) return no("not_live");
  if (!b.isActive) return no("brand_inactive");
  if (b.reviewStatus !== "approved") return no("brand_not_approved");
  if (Date.parse(d.startTime) > now) return no("not_started");
  if (Date.parse(d.endTime) <= now) return no("ended");
  if (Date.parse(d.validTill) <= now + MIN_VALIDITY_MS) return no("valid_till_soon");
  if (Number(d.allocatedCount) >= Number(d.maxAllocations)) return no("sold_out");
  if (d.codeMode === "unique" && !(Number(d.availableCodes) > 0)) return no("no_codes");
  if (b.shopId !== null && b.shopId === host.id) return no("own_brand");
  if (b.storeIdentifier && b.storeIdentifier.toLowerCase() === host.domain.toLowerCase()) return no("own_brand");
  if (b.shopId !== null && !b.advertiserInstalled) return no("advertiser_uninstalled");
  if (!b.budgetOk) return no("budget");
  if (b.isDemo && !host.isDevStore) return no("demo");
  if (!/^https:\/\//.test(b.website || "")) return no("no_website"); // v1 rule: CTA must be a real https store

  // Host controls
  const rule = ctx.rules?.[String(b.id)] ?? null;
  if (rule === "block") return no("blocked_brand");
  if (settings.approvalMode === "manual" && rule !== "allow") return no("not_approved");
  if (intersects(b.categories, ctx.blockedCategories)) return no("blocked_category");
  if (d.currency && currency && d.currency.toUpperCase() !== currency) return no("currency_mismatch");
  if (amount !== null && Number(d.minOrderAmount) > amount) return no("below_min_order");
  const same = intersects(b.categories, host.categories);
  if (same && !settings.allowSameCategory) return no("same_category");
  if (!b.categories || b.categories.length === 0) return no("uncategorised");
  return { reason: null, tier: same ? 1 : 0 };
}

export function score(d: Candidate, pid: string, opts: ScoreOptions = U1_SCORE): number {
  const s = d.stats ?? { serves30d: 0, claims30d: 0, claims90d: 0, redemptions90d: 0, serves24h: 0 };
  const claimRate = (Number(s.claims30d) + 1) / (Number(s.serves30d) + 20); // Bayesian, prior 5%
  const redeemRate = opts.useRedeemRate ? (Number(s.redemptions90d) + 1) / (Number(s.claims90d) + 4) : 1;
  let base = claimRate * (0.5 + redeemRate);
  if (Number(s.serves30d) < EXPLORATION_SERVES) base = Math.max(base, EXPLORATION_FLOOR * (0.5 + redeemRate));
  const u = hash32(`${pid}:${d.dealId}`) / 2 ** 32;
  return base * (0.85 + 0.3 * u);
}

function toOut(d: Candidate): OfferOut {
  return {
    dealId: d.dealId,
    title: d.title,
    description: d.description,
    image: d.image,
    category: d.category,
    validTill: d.validTill,
    brand: { id: d.brand.id, name: d.brand.name, tagline: d.brand.tagline, logo: d.brand.logo, website: d.brand.website },
  };
}

/** Full 7.1 pipeline: host checks, eligibility, ranking, brand dedupe, max_offers. */
export function selectOffers(ctx: OfferContext, opts: ScoreOptions = U1_SCORE, limit?: number): SelectionResult {
  const pid = ctx.order?.pid ?? "";
  const empty = (reason: SelectionResult["reason"], hostShopId: number | null = null): SelectionResult => ({
    reason, hostShopId, offers: [], claimed: ctx.claimed ?? null, excluded: {},
  });
  if (!ctx.order || !ctx.host || ctx.host.uninstalledAt) return empty("host_unknown");
  const settings = effectiveSettings(ctx.settings);
  if (!settings.offersEnabled) return empty("host_disabled", ctx.host.id);
  // Competitor safety first: without the host's categories we cannot prove a brand is not a competitor.
  if (!ctx.host.categories || ctx.host.categories.length === 0) return empty("host_no_category", ctx.host.id);

  const excluded: Record<string, string> = {};
  const ranked: { d: Candidate; tier: number; score: number }[] = [];
  for (const d of ctx.candidates ?? []) {
    const { reason, tier } = evaluateDeal(d, ctx, settings);
    if (reason) {
      excluded[String(d.dealId)] = reason;
      continue;
    }
    ranked.push({ d, tier, score: score(d, pid, opts) });
  }
  ranked.sort((a, b) =>
    a.tier - b.tier ||
    b.score - a.score ||
    Number(a.d.stats?.serves24h ?? 0) - Number(b.d.stats?.serves24h ?? 0) ||
    a.d.dealId - b.d.dealId
  );
  const seenBrands = new Set<number>();
  const take = Math.min(settings.maxOffers, limit && limit > 0 ? limit : 12);
  const offers: OfferOut[] = [];
  for (const r of ranked) {
    if (seenBrands.has(r.d.brandId)) {
      excluded[String(r.d.dealId)] = "brand_dedupe";
      continue;
    }
    seenBrands.add(r.d.brandId);
    if (offers.length < take) offers.push(toOut(r.d));
    else excluded[String(r.d.dealId)] = "max_offers";
  }
  return {
    reason: offers.length ? null : "no_eligible",
    hostShopId: ctx.host.id,
    offers,
    claimed: ctx.claimed ?? null,
    excluded,
  };
}

/** Claim-time re-check of a single deal (7.2). */
export function isDealClaimable(ctx: OfferContext, dealId: number): { ok: boolean; reason: string | null } {
  if (!ctx.order || !ctx.host || ctx.host.uninstalledAt) return { ok: false, reason: "host_unknown" };
  const settings = effectiveSettings(ctx.settings);
  if (!settings.offersEnabled) return { ok: false, reason: "host_disabled" };
  if (!ctx.host.categories || ctx.host.categories.length === 0) return { ok: false, reason: "host_no_category" };
  const d = (ctx.candidates ?? []).find((c) => c.dealId === dealId);
  if (!d) return { ok: false, reason: "not_candidate" };
  const { reason } = evaluateDeal(d, ctx, settings);
  return { ok: reason === null, reason };
}
