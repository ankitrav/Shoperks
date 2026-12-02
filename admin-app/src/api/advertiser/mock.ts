// In-memory mock of the advertiser and legal endpoints. Only bundled with --mock (build.mjs stubs any `/mock`).
// Scenarios (?mock=<name>, added to the ones in ../mock.ts):
//   default      Publish offers off, host terms accepted     adv          on, approved brand, offers, learning on
//   adv-new      on, no brand yet                             adv-scope    on, brand, discount permission missing
//   adv-pending  on, brand waiting for review, first offer    terms        host terms not accepted yet (Home card)
//   nolegal      texts not published yet (cannot turn on)     fail-save    saves fail
//   adv-error    as adv, numbers fail to load (WP11)           adv-slow     as adv, every call takes 5 s (WP11)
import { LEARNING_CONSENT } from '../../lib/legal';
import { ApiError } from '../types';
import type { AdvBrand, AdvState, AdvertiserApi, LegalDoc, LegalState, Offer, OfferInput } from './types';

const scenario = new URLSearchParams(location.search).get('mock') || 'default';
const V = LEARNING_CONSENT.version;
const DAY = 86_400_000;
const iso = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const delay = (ms = scenario === 'slow' || scenario === 'adv-slow' ? 5000 : 250) => new Promise((r) => setTimeout(r, ms));
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const on = (v: string | null = V): LegalState => ({ active: true, version: v, acceptedAt: iso(-12) });
const off = (): LegalState => ({ active: false, version: null, acceptedAt: null });

// WP11: adv-error and adv-slow are the adv store with failing or slow numbers.
export const ADV_DATA = ['adv', 'adv-error', 'adv-slow'].includes(scenario);
const enabled = ADV_DATA || ['adv-new', 'adv-scope', 'adv-pending'].includes(scenario);

const brand = (review: AdvBrand['reviewStatus']): AdvBrand => ({
  brandId: 'b_pahadi', name: 'Pahadi Threads', tagline: 'Handwoven in the hills', logo: '', website: 'https://pahadithreads.in',
  supportEmail: 'help@pahadithreads.in', categories: ['fashion_apparel'], reviewStatus: review, isActive: true,
  discountLinkForceCopy: false, discountLink: { mode: 'auto', host: 'pahadithreads.in', checkedAt: iso(-1) },
});

function offer(id: string, o: Partial<Offer>): Offer {
  return {
    id, version: 1, status: 'live', title: '15% off at Pahadi Threads', description: '', image: '', discountType: 'percentage',
    discountValue: 15, currency: 'INR', redeemMinSubtotal: 0, showMinHostOrder: 0, startsAt: iso(-10), endsAt: iso(20),
    validityDays: 21, maxClaims: 200, claimed: 0, codePrefix: 'PAHADI', liftTest: true, createdAt: iso(-10),
    combinesWith: { orderDiscounts: false, productDiscounts: false, shippingDiscounts: true },
    replacesId: null, replacedById: null, pool: { available: 0, assigned: 0, redeemed: 0 }, cohort: null, ...o,
  };
}

const OFFERS: Offer[] = ADV_DATA ? [
  offer('101', { claimed: 88, pool: { available: 412, assigned: 67, redeemed: 21 }, cohort: { no: 2, expiresAt: iso(27), available: 412 } }),
  offer('102', { status: 'paused', title: '₹200 off shawls', discountType: 'fixed_amount', discountValue: 200, redeemMinSubtotal: 1499,
                 claimed: 40, maxClaims: 100, liftTest: false, pool: { available: 60, assigned: 31, redeemed: 9 } }),
  offer('103', { status: 'live', title: '10% off scarves', discountValue: 10, claimed: 150, maxClaims: 150, pool: { available: 0, assigned: 120, redeemed: 30 } }),
  offer('100', { status: 'ended', title: '12% off first order', discountValue: 12, claimed: 200, endsAt: iso(-3), pool: { available: 0, assigned: 150, redeemed: 50 } }),
] : scenario === 'adv-pending' ? [offer('201', { status: 'pending_review' })] : [];

const state = {
  enabled,
  terms: enabled ? on() : off(),
  learning: ADV_DATA ? on() : off(),
  brand: ADV_DATA || scenario === 'adv-scope' ? brand('approved') : scenario === 'adv-pending' ? brand('pending') : null as AdvBrand | null,
  granted: enabled && scenario !== 'adv-scope' ? ['read_orders', 'write_discounts'] : ['read_orders'],
  hostTerms: scenario !== 'terms',
  offers: OFFERS,
  seq: 300,
};

const missing = () => (state.granted.includes('write_discounts') ? [] : ['write_discounts']);

/** Used by ../mock.ts bootstrap so roles and scopes agree with the advertiser mock. */
export function mockAdvertiserBoot() {
  return { advertiser: state.enabled, granted: [...state.granted] };
}

function docs(): LegalDoc[] {
  if (scenario === 'nolegal') return [];
  const url = 'https://www.shoperks.in/legal/';
  return [
    { doc: 'advertiser_learning_consent', version: V, url: url + `advertiser-terms-${V}.html#learning`, sha256: 'e'.repeat(64), accepted: state.learning.active },
    { doc: 'advertiser_terms', version: V, url: url + `advertiser-terms-${V}.html`, sha256: '1'.repeat(64), accepted: state.terms.active },
    { doc: 'host_terms', version: V, url: url + `host-terms-${V}.html`, sha256: 'a'.repeat(64), accepted: state.hostTerms },
  ];
}

function failSave() {
  if (scenario === 'fail-save') throw new ApiError(500, 'internal');
}

function find(id: string): Offer {
  const o = state.offers.find((x) => x.id === id);
  if (!o) throw new ApiError(404, 'offer_not_found');
  if (o.replacedById) throw new ApiError(409, 'offer_replaced');
  return o;
}

function apply(o: Offer, p: OfferInput): Offer {
  const n = { ...o, ...clone(p) } as Offer;
  if (p.codePrefix === '' || p.codePrefix === null) n.codePrefix = null;
  return n;
}

export const mockAdvertiserApi: AdvertiserApi = {
  async legalCurrent() {
    await delay(120);
    return docs();
  },
  async acceptHostTerms(version) {
    await delay();
    failSave();
    state.hostTerms = true;
    return { doc: 'host_terms', version, acceptedAt: new Date().toISOString() };
  },
  async state(): Promise<AdvState> {
    await delay();
    return {
      enabled: state.enabled, enabledAt: state.enabled ? iso(-12) : null, primaryDomain: 'pahadithreads.in', currency: 'INR',
      shopCategories: ['fashion_apparel'], scopes: { granted: [...state.granted], missing: missing() },
      terms: clone(state.terms), learning: clone(state.learning), brand: clone(state.brand),
    };
  },
  async enable(body) {
    await delay();
    failSave();
    if (!body.acceptTerms?.version) throw new ApiError(400, 'terms_required');
    if (scenario === 'nolegal' || body.acceptTerms.version !== V) throw new ApiError(400, 'unknown_version');
    state.enabled = true;
    state.terms = on();
    if (body.learningConsent) state.learning = on(body.learningConsent.version);
    return missing().length ? { ok: true, needsScopes: missing() } : { ok: true };
  },
  async refreshScopes() {
    await delay();
    // Only called after the (mock) Shopify prompt was approved.
    if (!state.granted.includes('write_discounts')) state.granted.push('write_discounts');
    return { granted: [...state.granted], missing: missing() };
  },
  async setLearning(isOn, version) {
    await delay();
    failSave();
    if (!state.terms.active) throw new ApiError(403, 'advertiser_not_enabled');
    state.learning = isOn ? on(version ?? V) : off();
    return { terms: clone(state.terms), learning: clone(state.learning) };
  },
  async saveBrand(patch) {
    await delay();
    failSave();
    if (!state.enabled) throw new ApiError(403, 'advertiser_not_enabled');
    if (patch.name && /^alpha$/i.test(patch.name)) throw new ApiError(409, 'name_taken');
    if (!state.brand) {
      if (!patch.name || !patch.website || !patch.categories?.length) throw new ApiError(400, 'brand_incomplete');
      state.brand = { ...brand('pending'), ...clone(patch), discountLink: { mode: 'copy', host: 'pahadithreads.in', checkedAt: null } } as AdvBrand;
    } else {
      state.brand = { ...state.brand, ...clone(patch) };
    }
    const b = state.brand;
    b.discountLink = { ...b.discountLink, mode: b.discountLinkForceCopy || !b.discountLink.checkedAt ? 'copy' : 'auto' };
    return clone(b);
  },
  async offers() {
    await delay();
    return clone(state.offers.filter((o) => !o.replacedById));
  },
  async createOffer(p) {
    await delay();
    failSave();
    if (!state.brand) throw new ApiError(409, 'brand_required');
    const o = apply(offer(String(++state.seq), { status: state.brand.reviewStatus === 'approved' ? 'live' : 'pending_review', createdAt: new Date().toISOString(),
      startsAt: new Date().toISOString(), codePrefix: null }), { validityDays: 21, liftTest: true, ...p });
    state.offers = [o, ...state.offers];
    return clone(o);
  },
  async updateOffer(id, p) {
    await delay();
    failSave();
    const o = find(id);
    if (o.status === 'ended') throw new ApiError(409, 'offer_ended');
    const versioned = (p.discountType !== undefined && p.discountType !== o.discountType) ||
      (p.discountValue !== undefined && p.discountValue !== o.discountValue) ||
      (p.redeemMinSubtotal !== undefined && p.redeemMinSubtotal !== o.redeemMinSubtotal);
    if (!versioned) {
      Object.assign(o, apply(o, p));
      return clone(o);
    }
    const n = apply({ ...o, id: String(++state.seq), version: o.version + 1, claimed: 0, replacesId: o.id,
      pool: { available: 0, assigned: 0, redeemed: 0 }, cohort: null }, p);
    o.status = 'ended';
    o.replacedById = n.id;
    state.offers = [n, ...state.offers];
    return clone(n);
  },
  async offerAction(id, action) {
    await delay();
    failSave();
    const o = find(id);
    if (action === 'pause' && (o.status === 'live' || o.status === 'pending_review')) o.status = 'paused';
    else if (action === 'resume' && o.status === 'paused') o.status = state.brand?.reviewStatus === 'approved' ? 'live' : 'pending_review';
    else if (action === 'end' && o.status !== 'ended') o.status = 'ended';
    else if (!(action === 'pause' && o.status === 'paused') && !(action === 'end' && o.status === 'ended')) throw new ApiError(409, 'invalid_transition');
    return clone(o);
  },
  async guidance() {
    await delay(150);
    return {
      label: 'Guidance from public sources, not from Shoperks or store data',
      rows: [],
      genericText: 'Most first-order offers are a clear percentage off or a round amount off. Make sure the minimum spend fits a normal order in your store.',
    };
  },
};
