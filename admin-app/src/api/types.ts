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

/** Reason codes the UI understands when visible=false. ASSUMPTION: exact strings. Unknown codes show "Not showing right now". */
export type HiddenReason = 'blocked' | 'needs_ok' | 'category_blocked' | 'same_category' | 'no_category' | string;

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
  role: 'host';
  from: string; // YYYY-MM-DD
  to: string; // YYYY-MM-DD
  groupBy: 'day' | 'brand';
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
