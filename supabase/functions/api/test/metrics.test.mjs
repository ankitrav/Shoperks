// Pure unit tests for lib/metrics.ts (no database).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseMetricsQuery, shapeMetrics } from '../lib/metrics.ts';

const q = (o) => new URLSearchParams(o);

test('parse: defaults to host, day, last 30 days ending today (UTC)', () => {
  assert.deepEqual(parseMetricsQuery(q({}), '2026-11-28'), { role: 'host', from: '2026-10-30', to: '2026-11-28', groupBy: 'day' });
});

test('parse: rejects bad role, groupBy, dates and ranges over 366 days', () => {
  assert.equal(parseMetricsQuery(q({ role: 'admin' })).error, 'invalid_role');
  assert.equal(parseMetricsQuery(q({ groupBy: 'host' })).error, 'invalid_group_by');
  assert.equal(parseMetricsQuery(q({ from: '2026-13-01', to: '2026-12-01' })).error, 'invalid_range');
  assert.equal(parseMetricsQuery(q({ from: '2026-12-02', to: '2026-12-01' })).error, 'invalid_range');
  assert.equal(parseMetricsQuery(q({ from: '2025-01-01', to: '2026-12-01' })).error, 'invalid_range');
});

const raw = (key, o = {}) => ({ key, label: o.label ?? null, impressions: 0, clicks: 0, serves: 0, claims: 0, verified_claims: 0,
  redemptions: 0, reversals: 0, redeemed_gmv: '0', host_earnings: '0', advertiser_spend: '0', ...o });

test('day grouping is dense and totals/rates are computed', () => {
  const r = shapeMetrics([raw('2026-11-02', { impressions: '10', clicks: '4', claims: '2', redemptions: '1', redeemed_gmv: '999.50' })],
    { role: 'host', from: '2026-11-01', to: '2026-11-03', groupBy: 'day' });
  assert.deepEqual(r.rows.map((x) => x.key), ['2026-11-01', '2026-11-02', '2026-11-03']);
  assert.equal(r.rows[0].claims, 0);
  assert.equal(r.rows[0].clickRate, null);
  assert.equal(r.totals.clickRate, 0.4);
  assert.equal(r.totals.claimRate, 0.5);
  assert.equal(r.totals.redemptionRate, 0.5);
  assert.equal(r.totals.redeemedGmv, 999.5);
  assert.equal(r.tz, 'UTC');
});

test('advertiser view hides impressions/clicks and uses claims/serves', () => {
  const r = shapeMetrics([raw('2026-11-02', { serves: 20, claims: 5 })], { role: 'advertiser', from: '2026-11-02', to: '2026-11-02', groupBy: 'day' });
  assert.equal(r.totals.impressions, null);
  assert.equal(r.totals.clicks, null);
  assert.equal(r.totals.claimRate, 0.25);
});

test('brand grouping drops the host-level key 0 from rows but keeps it in totals', () => {
  const r = shapeMetrics([raw('0', { impressions: 50, clicks: 10 }), raw('7', { label: 'Alpha', serves: 8, claims: 2 }),
    raw('9', { label: 'Gamma', serves: 8, claims: 4 })], { role: 'host', from: '2026-11-01', to: '2026-11-30', groupBy: 'brand' });
  assert.deepEqual(r.rows.map((x) => [x.key, x.label]), [['9', 'Gamma'], ['7', 'Alpha']]);
  assert.equal(r.rows[0].claimRate, 0.5);
  assert.equal(r.rows[0].impressions, null);
  assert.equal(r.totals.impressions, 50);
  assert.equal(r.totals.claims, 6);
  assert.equal(r.totals.claimRate, 0.6);
});
