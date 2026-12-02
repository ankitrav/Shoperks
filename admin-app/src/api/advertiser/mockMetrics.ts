// Mock numbers for /metrics?role=advertiser (WP11). Only bundled with --mock (imported by ../mock.ts).
// Deterministic (same day, same numbers) so screenshots are stable. Scenarios: adv (data), adv-error (fails),
// adv-slow (5 s), adv-new / adv-scope / adv-pending (on, nothing yet), anything else (Publish offers off: 403).
import { rangeDays } from '../../lib/dates';
import { dailyMetrics } from '../fixtures';
import { ApiError, Metrics, MetricsQuery, MetricsResponse, MetricsRow } from '../types';
import { ADV_DATA } from './mock';

const scenario = new URLSearchParams(location.search).get('mock') || 'default';
const ON = ADV_DATA || ['adv-new', 'adv-scope', 'adv-pending'].includes(scenario);
const DEALS: [string, string, number][] = [
  ['101', '15% off at Pahadi Threads', 0.5], ['102', '₹200 off shawls', 0.2], ['103', '10% off scarves', 0.2], ['100', '12% off first order', 0.1],
];
const CATS: [string, string, number][] = [
  ['beauty_skincare', 'Skincare', 0.38], ['home_decor', 'Home decor', 0.27], ['beverages', 'Coffee, tea and drinks', 0.2], ['_other', 'Other stores', 0.15],
];

type C = Required<Pick<Metrics, 'serves' | 'claims' | 'redemptions' | 'reversals' | 'redeemedGmv' | 'shopClicks' | 'attributedOrders'>> & {
  auto: number; remindersSent: number; redeemedAfterReminder: number; expiredClaims: number; expiredUnused: number;
};
const zero = (): C => ({ serves: 0, claims: 0, redemptions: 0, reversals: 0, redeemedGmv: 0, shopClicks: 0, attributedOrders: 0,
  auto: 0, remindersSent: 0, redeemedAfterReminder: 0, expiredClaims: 0, expiredUnused: 0 });

function day(d: string, w: number): C {
  if (!ADV_DATA) return zero();
  const serves = Math.round(dailyMetrics(d).serves * 0.35 * w);
  const claims = Math.round(serves * 0.18);
  const shopClicks = Math.round(claims * 0.8);
  const redemptions = Math.round(claims * 0.32);
  const remindersSent = Math.round(claims * 0.2);
  const expiredClaims = Math.round(claims * 0.45);
  return {
    serves, claims, redemptions, reversals: redemptions > 3 ? 1 : 0, redeemedGmv: redemptions * 1450, shopClicks,
    attributedOrders: redemptions + Math.round(shopClicks * 0.06), auto: Math.round(shopClicks * 0.7), remindersSent,
    redeemedAfterReminder: Math.round(remindersSent * 0.3), expiredClaims, expiredUnused: Math.round(expiredClaims * 0.6),
  };
}

function add(a: C, b: C): C {
  const o = { ...a };
  for (const k of Object.keys(o) as (keyof C)[]) o[k] += b[k];
  return o;
}

const r = (n: number, d: number) => (d ? Math.round((n / d) * 10000) / 10000 : null);

function finish(c: C, daysToRedeem: number | null): Metrics {
  return {
    impressions: 0, clicks: 0, serves: c.serves, claims: c.claims, redemptions: c.redemptions, reversals: c.reversals,
    redeemedGmv: c.redeemedGmv, shopClicks: c.shopClicks, autoApplyShare: r(c.auto, c.shopClicks), attributedOrders: c.attributedOrders,
    remindersSent: c.remindersSent, redeemedAfterReminder: c.redeemedAfterReminder, redeemedAfterReminderRate: r(c.redeemedAfterReminder, c.remindersSent),
    expiredClaims: c.expiredClaims, expiredUnused: c.expiredUnused, expiredUnusedRate: r(c.expiredUnused, c.expiredClaims),
    daysToRedeem: c.redemptions ? daysToRedeem : null,
  };
}

export function mockAdvMetrics(q: MetricsQuery): MetricsResponse {
  if (!ON) throw new ApiError(403, 'advertiser_not_enabled');
  if (scenario === 'adv-error') throw new ApiError(500, 'internal');
  const deals = DEALS.filter(([id]) => !q.dealId || id === q.dealId);
  const days = rangeDays(q.from, q.to);
  const sum = (w: number) => days.reduce((t, d) => add(t, day(d, w)), zero());
  const wAll = deals.reduce((s, d) => s + d[2], 0);
  const totals = finish(sum(wAll), 5.5);
  let rows: MetricsRow[];
  if (q.groupBy === 'day') rows = days.map((d) => ({ key: d, ...finish(day(d, wAll), 5.5) }));
  else if (q.groupBy === 'deal') {
    rows = deals.map(([id, label, w], i) => ({ key: id, label, ...finish(sum(w), 4 + i * 1.5) })).filter((x) => (x.serves ?? 0) > 0);
  } else if (q.groupBy === 'host_category') {
    rows = CATS.map(([key, label, w]) => ({ key, label, ...finish(sum(wAll * w), null) })).filter((x) => (x.serves ?? 0) > 0);
  } else rows = [];
  return { totals, rows, tz: 'UTC' };
}
