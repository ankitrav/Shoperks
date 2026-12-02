// In-memory mock of the admin API (SCOPE 6.1). Only bundled when built with --mock.
// Scenario is picked with ?mock=<name> on any page:
//   default  onboarded store with data      new     fresh install (onboarding step 1)
//   waiting  category done, banner not seen empty   onboarded, no orders yet
//   error    numbers fail to load            down    bootstrap fails (whole app error)
//   slow     every call takes 5 s            off     partner offers turned off
//   fail-save  settings and brand changes fail to save
import { addDays, rangeDays } from '../lib/dates';
import { brandVisibility } from '../lib/visibility';
import { mockAdvertiserBoot } from './advertiser/mock';
import { mockAdvMetrics } from './advertiser/mockMetrics';
import { BRANDS, CATEGORIES, DEFAULT_SETTINGS, SHOP, dailyMetrics } from './fixtures';
import { AdminApi, ApiError, Bootstrap, Brand, BrandRule, HostSettings, Metrics, MetricsQuery, MetricsResponse } from './types';

const scenario = new URLSearchParams(location.search).get('mock') || 'default';

const state = {
  shop: { ...SHOP, categories: scenario === 'new' ? [] : [...(SHOP.categories || [])] },
  settings: { ...DEFAULT_SETTINGS, offersEnabled: scenario !== 'off' } as HostSettings,
  step: (scenario === 'new' ? 1 : scenario === 'waiting' ? 2 : 3) as 1 | 2 | 3,
  blockSeen: !(scenario === 'new' || scenario === 'waiting'),
  editorOpenedAt: 0,
  rules: Object.fromEntries(BRANDS.map((b) => [b.brandId, b.rule])) as Record<string, BrandRule>,
  noData: scenario === 'new' || scenario === 'waiting' || scenario === 'empty',
};

const delay = (ms = scenario === 'slow' ? 5000 : 250) => new Promise((r) => setTimeout(r, ms));
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

function sumRange(from: string, to: string): Metrics {
  const t = { impressions: 0, clicks: 0, claims: 0, serves: 0 };
  if (state.noData) return t;
  for (const d of rangeDays(from, to)) {
    const m = dailyMetrics(d);
    t.impressions += m.impressions;
    t.clicks += m.clicks;
    t.claims += m.claims;
    t.serves += m.serves;
  }
  return t;
}

function brandList(): Brand[] {
  return BRANDS.map((b) => {
    const rule = state.rules[b.brandId] ?? null;
    const v = brandVisibility({ categories: b.categories, rule }, state.settings, state.shop.categories || []);
    return { ...b, rule, sameCategory: v.sameCategory, visible: v.visible, ...(v.reason ? { reason: v.reason } : {}) };
  });
}

/** Mock only: the banner "appears" 8 s after the merchant opens the checkout editor. */
export function mockEditorOpened() {
  if (!state.editorOpenedAt) state.editorOpenedAt = Date.now();
}

export const mockApi: AdminApi = {
  async bootstrap() {
    await delay();
    if (scenario === 'down') throw new ApiError(503, 'unavailable');
    if (!state.blockSeen && state.editorOpenedAt && Date.now() - state.editorOpenedAt > 8000) state.blockSeen = true;
    const today = new Date().toISOString().slice(0, 10);
    const b: Bootstrap = {
      shop: clone(state.shop),
      roles: { host: true, advertiser: mockAdvertiserBoot().advertiser },
      onboarding: { step: state.step, blockSeen: state.blockSeen },
      settings: clone(state.settings),
      summary30d: sumRange(addDays(today, -29), today),
      scopes: { granted: mockAdvertiserBoot().granted, missing: [] },
    };
    return b;
  },
  async categories() {
    await delay(80);
    return clone(CATEGORIES);
  },
  async saveCategories(categories) {
    await delay();
    if (!categories.length || categories.length > 3) throw new ApiError(400, 'invalid_categories');
    state.shop.categories = [...categories];
    if (state.step < 2) state.step = 2;
    return { ok: true, step: state.step };
  },
  async completeOnboarding() {
    await delay();
    state.step = 3;
    return { ok: true, step: 3 };
  },
  async getSettings() {
    await delay();
    return clone(state.settings);
  },
  async putSettings(patch) {
    await delay();
    if (scenario === 'fail-save') throw new ApiError(500, 'internal');
    if (patch.maxOffers !== undefined && (patch.maxOffers < 1 || patch.maxOffers > 5)) throw new ApiError(400, 'invalid_max_offers');
    state.settings = { ...state.settings, ...clone(patch) };
    return clone(state.settings);
  },
  async brands(filter = 'all') {
    await delay();
    const list = brandList();
    if (filter === 'allowed') return list.filter((b) => b.rule === 'allow');
    if (filter === 'blocked') return list.filter((b) => b.rule === 'block');
    if (filter === 'same_category') return list.filter((b) => b.sameCategory);
    return list;
  },
  async setBrandRule(brandId, rule) {
    await delay();
    if (scenario === 'fail-save') throw new ApiError(500, 'internal');
    if (!(brandId in state.rules)) throw new ApiError(404, 'brand_not_found');
    state.rules[brandId] = rule;
    const b = brandList().find((x) => x.brandId === brandId)!;
    return { brandId, rule, visible: b.visible };
  },
  async metrics(q: MetricsQuery): Promise<MetricsResponse> {
    await delay(scenario === 'adv-slow' ? 5000 : undefined);
    if (q.role === 'advertiser') return mockAdvMetrics(q); // WP11
    if (scenario === 'error') throw new ApiError(500, 'internal');
    const totals = sumRange(q.from, q.to);
    if (q.groupBy === 'day') {
      const rows = rangeDays(q.from, q.to).map((d) => ({ key: d, ...(state.noData ? { impressions: 0, clicks: 0, claims: 0, serves: 0 } : dailyMetrics(d)) }));
      return { totals, rows, tz: 'UTC' };
    }
    const shown = brandList().filter((b) => b.visible);
    const weights = [0.42, 0.27, 0.17, 0.09, 0.05];
    const rows = shown.slice(0, 5).map((b, i) => {
      const w = weights[i] ?? 0;
      return { key: b.brandId, label: b.name, impressions: 0, clicks: Math.round(totals.clicks * w), claims: Math.round(totals.claims * w) };
    });
    return { totals, rows: rows.filter((r) => r.claims > 0), tz: 'UTC' };
  },
};
