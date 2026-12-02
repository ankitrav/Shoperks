// Types for the Update 2 advertiser ("Publish offers") and legal endpoints (docs/v2/SCOPE_U2.md 10.2, SCOPE 6.1).
// Server: supabase/functions/admin/advertiser.ts and migration 014 (fn_advertiser_*_json shapes).

export type LegalDocName = 'host_terms' | 'advertiser_terms' | 'advertiser_learning_consent';

export interface LegalDoc {
  doc: LegalDocName;
  version: string;
  url: string;
  sha256: string;
  /** This shop accepted exactly this version and has not revoked it. */
  accepted: boolean;
}

export interface LegalState {
  active: boolean;
  version: string | null;
  acceptedAt: string | null;
}

export type ReviewStatus = 'pending' | 'approved' | 'rejected' | 'suspended';

export interface AdvBrand {
  brandId: string;
  name: string;
  tagline: string;
  logo: string;
  website: string;
  supportEmail: string;
  categories: string[];
  reviewStatus: ReviewStatus;
  isActive: boolean;
  /** The advertiser turned auto-apply links off (buyers always get a copy button anyway). */
  discountLinkForceCopy: boolean;
  discountLink: { mode: 'auto' | 'copy'; host: string | null; checkedAt: string | null };
  /** Name, line, logo, website or category changes of an approved brand, waiting for Shoperks (review U2 H1). */
  pendingReview?: PendingReview<'name' | 'tagline' | 'logo' | 'website' | 'categories'> | null;
}

export interface PendingReview<K extends string> {
  fields: Partial<Record<K, string | string[]>>;
  submittedAt: string;
}

export type BrandInput = Partial<Pick<AdvBrand, 'name' | 'tagline' | 'logo' | 'website' | 'supportEmail' | 'categories' | 'discountLinkForceCopy'>>;

export interface AdvState {
  enabled: boolean;
  enabledAt: string | null;
  primaryDomain: string | null;
  currency: string | null;
  shopCategories: string[];
  scopes: { granted: string[]; missing: string[] };
  terms: LegalState;
  learning: LegalState;
  brand: AdvBrand | null;
}

export type OfferStatus = 'pending_review' | 'live' | 'paused' | 'ended';
export type DiscountType = 'percentage' | 'fixed_amount';

export interface Offer {
  id: string;
  version: number;
  status: OfferStatus;
  title: string;
  description: string;
  image: string;
  discountType: DiscountType;
  discountValue: number;
  currency: string;
  redeemMinSubtotal: number;
  showMinHostOrder: number;
  startsAt: string;
  endsAt: string;
  validityDays: number;
  maxClaims: number;
  claimed: number;
  codePrefix: string | null;
  combinesWith: { orderDiscounts: boolean; productDiscounts: boolean; shippingDiscounts: boolean };
  liftTest: boolean;
  createdAt: string;
  replacesId: string | null;
  replacedById: string | null;
  pool: { available: number; assigned: number; redeemed: number };
  /** Title, description or image changes of a live offer, waiting for Shoperks (review U2 H1). */
  pendingReview?: PendingReview<'title' | 'description' | 'image'> | null;
  /** Current code cohort (WP9). null until codes are made. */
  cohort: { no: number; expiresAt: string; available: number } | null;
}

export interface OfferInput {
  title?: string;
  description?: string;
  discountType?: DiscountType;
  discountValue?: number;
  redeemMinSubtotal?: number;
  endsAt?: string;
  validityDays?: number;
  maxClaims?: number;
  codePrefix?: string | null;
  liftTest?: boolean;
}

export interface GuidanceRow {
  category: string | null;
  unit: 'percent' | 'amount_inr';
  typicalMin: number;
  typicalMax: number;
  sourceName: string;
  sourceUrl: string;
  asOf: string;
  note: string;
}

export interface Guidance {
  label: string;
  rows: GuidanceRow[];
  genericText: string;
}

export interface EnableBody {
  acceptTerms: { version: string };
  learningConsent: { version: string } | null;
}

/** GET /advertiser/offers/:id/lift (SCOPE_U2 7.4; WP21, server: api/lib/lift.ts). */
export type LiftStatus = 'not_enough_data' | 'no_clear_difference' | 'result';
export interface LiftArm {
  serves: number;
  orders: number;
  orderRate: number | null;
  ordersPer1000: number | null;
  ci: [number, number] | null;
  revenuePerServe: number | null;
  ordersAny: number;
  claims: number;
}
export interface LiftReport {
  offerId: string;
  inTest: boolean;
  running: boolean;
  controlShare: number;
  currency: string | null;
  from: string;
  to: string;
  tz: 'UTC';
  status: LiftStatus;
  arms: { coupon: LiftArm; link: LiftArm };
  diff: { ordersPer1000: number; ci: [number, number] } | null;
  revenueDiff: { perServe: number; ci: [number, number]; clear: boolean } | null;
  relativeLift: number | null;
  warnings: string[];
  headline: string;
  message: string;
  limits: string[];
  minimums: { servesPerArm: number; ordersTotal: number; ordersControl: number };
}

export interface AdvertiserApi {
  legalCurrent(): Promise<LegalDoc[]>;
  acceptHostTerms(version: string): Promise<{ doc: 'host_terms'; version: string; acceptedAt: string }>;
  state(): Promise<AdvState>;
  enable(body: EnableBody): Promise<{ ok: true; needsScopes?: string[] }>;
  refreshScopes(): Promise<{ granted: string[]; missing: string[] }>;
  setLearning(on: boolean, version?: string): Promise<{ terms: LegalState; learning: LegalState }>;
  saveBrand(patch: BrandInput): Promise<AdvBrand>;
  offers(): Promise<Offer[]>;
  createOffer(o: OfferInput): Promise<Offer>;
  updateOffer(id: string, o: OfferInput): Promise<Offer>;
  offerAction(id: string, action: 'pause' | 'resume' | 'end'): Promise<Offer>;
  guidance(category?: string): Promise<Guidance>;
  /** 404 not_in_test when the offer is not in the lift test. */
  lift(id: string, range?: { from: string; to: string }): Promise<LiftReport>;
}
