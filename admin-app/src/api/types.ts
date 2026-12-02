// Types for the admin API contract in docs/v2/SCOPE.md section 6.1 (Update 1 endpoints only).
// Fields marked "ASSUMPTION" are not in SCOPE 6.1 yet; see docs/v2/ui/README.md.

export type CategoryCode = string;

export interface Category {
  code: CategoryCode;
  label: string;
}

export interface Shop {
  domain: string; // e.g. pahadi-threads.myshopify.com
  name: string;
  currency: string;
  timezone: string;
  /** ASSUMPTION: the merchant's 1 to 3 categories, needed for "Shops like yours" copy and Settings. */
  categories?: CategoryCode[];
}

export interface HostSettings {
  offersEnabled: boolean;
  allowSameCategory: boolean;
  approvalMode: 'auto' | 'manual';
  maxOffers: number;
  blockedCategories: CategoryCode[];
}

export interface Metrics {
  impressions: number;
  clicks: number;
  claims: number;
  serves?: number;
  verifiedClaims?: number; // U2
  redemptions?: number; // U2
  // Update 2, WP11 (supabase/functions/api/lib/metrics.ts). Advertiser-only fields are null in the host view.
  reversals?: number;
  redeemedGmv?: number;
  shopClicks?: number;
  autoApplyShare?: number | null;
  attributedOrders?: number;
  remindersSent?: number | null;
  redeemedAfterReminder?: number | null;
  redeemedAfterReminderRate?: number | null;
  expiredClaims?: number | null;
  expiredUnused?: number | null;
  expiredUnusedRate?: number | null;
  daysToRedeem?: number | null;
}

/** ASSUMPTION (optional): server-side banner health. If absent the UI derives it. */
export type BannerHealth = 'live' | 'waiting' | 'missing' | 'not_added';

export type OnboardingStep = 1 | 2 | 3;

export interface Bootstrap {
  shop: Shop;
  roles: { host: boolean; advertiser: boolean };
  onboarding: { step: OnboardingStep; blockSeen: boolean };
  settings: HostSettings;
  summary30d: Metrics;
  scopes: { granted: string[]; missing: string[] };
  health?: BannerHealth;
}

export type BrandRule = 'allow' | 'block' | null;

/**
 * Reason codes when visible=false (server: hostBrandList in supabase/functions/api/lib/selection.ts, the same
 * rules /offers uses). host_no_category: the store has not picked what it sells (no offers at all);
 * currency_mismatch: the brand's offers are in another currency; no_live_offer: nothing claimable right now.
 * Unknown codes show "Not showing right now".
 */
export type HiddenReason =
  | 'blocked' | 'needs_ok' | 'category_blocked' | 'same_category' | 'no_category'
  | 'host_no_category' | 'currency_mismatch' | 'no_live_offer' | string;

export interface Brand {
  brandId: string;
  name: string;
  logo: string | null;
  tagline: string;
  categories: CategoryCode[];
  sameCategory: boolean;
  rule: BrandRule;
  visible: boolean;
  reason?: HiddenReason;
}

export type BrandFilter = 'all' | 'allowed' | 'blocked' | 'same_category';

export interface MetricsRow extends Metrics {
  key: string; // day: YYYY-MM-DD, brand: brandId
  /** ASSUMPTION: display name for groupBy=brand rows. */
  label?: string;
}

export interface MetricsResponse {
  totals: Metrics;
  rows: MetricsRow[];
  tz: string;
}

export interface MetricsQuery {
  role: 'host' | 'advertiser';
  from: string; // YYYY-MM-DD
  to: string; // YYYY-MM-DD
  /** deal = offer rows; host_category (advertiser only): kinds of stores, never store names. */
  groupBy: 'day' | 'brand' | 'deal' | 'host_category';
  /** One offer only (advertiser offer page). */
  dealId?: string;
}

export interface AdminApi {
  bootstrap(): Promise<Bootstrap>;
  categories(): Promise<Category[]>;
  saveCategories(categories: CategoryCode[]): Promise<{ ok: true; step: number }>;
  completeOnboarding(): Promise<{ ok: true; step: number }>;
  getSettings(): Promise<HostSettings>;
  putSettings(patch: Partial<HostSettings>): Promise<HostSettings>;
  brands(filter?: BrandFilter): Promise<Brand[]>;
  setBrandRule(brandId: string, rule: BrandRule): Promise<{ brandId: string; rule: BrandRule; visible: boolean }>;
  metrics(q: MetricsQuery): Promise<MetricsResponse>;
}

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}
