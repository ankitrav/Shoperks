// Shared pieces of the "Publish offers" numbers (WP11): advertiser Home and the per-offer results page.
// Plain words only: "Saw your offer", "Visited your store", never "serves", "advertiser" or "host".
import { useEffect, useRef, useState } from 'preact/hooks';
import { api } from '../api';
import type { Metrics, MetricsRow } from '../api/types';
import { change, fmtNum, fmtPct } from '../lib/format';
import { RANGE_LABELS, RangeKey, rangeFor, shortDay } from '../lib/dates';
import { money } from '../screens/MyOffers';
import { Card, Skel } from './kit';

/** API rates are 0..1; shown as "12.5%". */
export const ratePct = (v: number | null | undefined) => fmtPct(v === null || v === undefined ? null : v * 100);
const claimRate = (m: Metrics) => (m.serves ? m.claims / m.serves : null);

interface Tile {
  key: string;
  label: string;
  value: string;
  ch: ReturnType<typeof change>;
  help?: string;
}

export function AdvTiles(props: { totals: Metrics | null; prev: Metrics | null; currency: string | null; stale: boolean }) {
  const t = props.totals;
  const p = props.prev;
  const tiles: Tile[] = t
    ? [
        { key: 'serves', label: 'Saw your offer', value: fmtNum(t.serves ?? 0), ch: change(t.serves ?? 0, p?.serves),
          help: 'Buyers on other shops who saw your offer on their rewards page.' },
        { key: 'claims', label: 'Claimed a coupon', value: fmtNum(t.claims), ch: change(t.claims, p?.claims) },
        { key: 'rate', label: 'Claim rate', value: ratePct(claimRate(t)), ch: p && claimRate(p) ? change(claimRate(t) ?? 0, claimRate(p)) : null,
          help: 'Out of 100 buyers who saw your offer, how many claimed.' },
        { key: 'shop', label: 'Visited your store', value: fmtNum(t.shopClicks ?? 0), ch: change(t.shopClicks ?? 0, p?.shopClicks) },
        { key: 'used', label: 'Used the coupon', value: fmtNum(t.redemptions ?? 0), ch: change(t.redemptions ?? 0, p?.redemptions),
          help: 'Paid orders on your store with a Shoperks code. Cancelled or fully refunded orders are not counted.' },
        { key: 'sales', label: 'Sales with your codes', value: money(t.redeemedGmv ?? 0, props.currency), ch: change(t.redeemedGmv ?? 0, p?.redeemedGmv) },
      ]
    : [];
  return (
    <ul class="tiles-metrics tiles-6" aria-busy={props.stale ? 'true' : 'false'}>
      {t
        ? tiles.map((x) => (
            <li class="card metric" key={x.key}>
              <p class="metric-label">{x.label}</p>
              <p class="metric-value">{x.value}</p>
              <p class={'metric-change ' + (x.ch ? 'ch-' + x.ch.dir : '')}>
                {x.ch ? (
                  <>
                    <span aria-hidden="true">{x.ch.dir === 'up' ? '↑ ' : x.ch.dir === 'down' ? '↓ ' : ''}</span>
                    {x.ch.text}
                  </>
                ) : (
                  <span class="muted">{props.stale ? ' ' : 'No earlier data to compare'}</span>
                )}
              </p>
              {x.help && <p class="help-inline">{x.help}</p>}
            </li>
          ))
        : [0, 1, 2, 3, 4, 5].map((i) => (
            <li class="card metric" key={i} aria-hidden="true">
              <Skel w="50%" />
              <Skel w="40%" h={28} class="mt" />
              <Skel w="70%" class="mt" />
            </li>
          ))}
    </ul>
  );
}

/** Claimed (bars) per UTC day with a text summary and a table for screen readers. */
export function DayBars(props: { days: MetricsRow[] | null; long: boolean; title?: string }) {
  const days = props.days;
  const title = props.title || 'Coupons claimed';
  if (!days) {
    return (
      <Card title={title} id="chart">
        <Skel w="60%" />
        <Skel h={180} class="mt" />
      </Card>
    );
  }
  const max = Math.max(...days.map((d) => d.claims), 1);
  const n = days.length;
  const W = 600;
  const H = 180;
  const bw = W / n;
  const every = n <= 7 ? 1 : n <= 31 ? 7 : 15;
  const total = days.reduce((s, d) => s + d.claims, 0);
  const used = days.reduce((s, d) => s + (d.redemptions ?? 0), 0);
  const summary = total === 0 ? 'No coupons claimed in these dates.' : `${fmtNum(total)} coupons claimed and ${fmtNum(used)} used in these dates.`;
  return (
    <Card title={title} id="chart">
      <p class="sub">{summary}</p>
      <svg class="chart" viewBox={`0 0 ${W} ${H + 22}`} role="img" aria-label={summary}>
        {days.map((d, i) => {
          const h = Math.max((d.claims / max) * H, d.claims > 0 ? 2 : 0);
          return (
            <g key={d.key}>
              <rect x={i * bw + bw * 0.15} y={H - h} width={bw * 0.7} height={h} rx={Math.min(3, bw * 0.2)} class="bar" />
              {i % every === 0 && (
                <text x={i === 0 ? i * bw + bw * 0.15 : i * bw + bw / 2} y={H + 16} text-anchor={i === 0 ? 'start' : 'middle'} class="axis">
                  {shortDay(d.key, props.long)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <details class="mt">
        <summary>Show as a table</summary>
        <div class="table-wrap">
          <table class="table">
            <caption class="sr-only">Per day (UTC)</caption>
            <thead>
              <tr>
                <th scope="col">Day</th>
                <th scope="col">Saw your offer</th>
                <th scope="col">Claimed</th>
                <th scope="col">Used</th>
              </tr>
            </thead>
            <tbody>
              {days.map((d) => (
                <tr key={d.key}>
                  <th scope="row">{shortDay(d.key, true)}</th>
                  <td>{fmtNum(d.serves ?? 0)}</td>
                  <td>{fmtNum(d.claims)}</td>
                  <td>{fmtNum(d.redemptions ?? 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </Card>
  );
}

/** Kinds of stores where buyers saw the offer. Never store names (the API has none to give). */
export function StoreKinds(props: { rows: MetricsRow[] | null }) {
  return (
    <Card title="Where your buyers came from" id="store-kinds"
      sub="By the kind of shop where buyers saw your offer. We never show which shops. Kinds with fewer than 3 shops are grouped as Other stores.">
      {!props.rows ? (
        <Skel h={96} />
      ) : props.rows.length === 0 ? (
        <p class="muted">Nothing yet in these dates.</p>
      ) : (
        <div class="table-wrap">
          <table class="table">
            <caption class="sr-only">Results by kind of shop</caption>
            <thead>
              <tr>
                <th scope="col">Kind of shop</th>
                <th scope="col">Saw your offer</th>
                <th scope="col">Claimed</th>
                <th scope="col">Used</th>
              </tr>
            </thead>
            <tbody>
              {props.rows.map((r) => (
                <tr key={r.key}>
                  <th scope="row">{r.label || r.key}</th>
                  <td>{fmtNum(r.serves ?? 0)}</td>
                  <td>{fmtNum(r.claims)}</td>
                  <td>{fmtNum(r.redemptions ?? 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

export interface AdvData {
  totals: Metrics;
  prev: Metrics;
  days: MetricsRow[];
  deals: MetricsRow[] | null;
  kinds: MetricsRow[];
  at: Date;
}

/**
 * Loads the advertiser numbers for a date range (and optionally one offer): per day, the previous period's totals,
 * kinds of shops and (Home only) per offer. Keeps the last good data on error (UX 1.3) and flags slow loads after 4 s.
 */
export function useAdvNumbers(range: RangeKey, dealId?: string) {
  const [data, setData] = useState<AdvData | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [slow, setSlow] = useState(false);
  const req = useRef(0);

  const load = async () => {
    const id = ++req.current;
    setLoading(true);
    setFailed(false);
    setSlow(false);
    const slowT = setTimeout(() => id === req.current && setSlow(true), 4000);
    const r = rangeFor(range);
    const base = { role: 'advertiser' as const, dealId };
    try {
      const [cur, prev, kinds, deals] = await Promise.all([
        api.metrics({ ...base, from: r.from, to: r.to, groupBy: 'day' }),
        api.metrics({ ...base, from: r.prevFrom, to: r.prevTo, groupBy: 'day' }),
        api.metrics({ ...base, from: r.from, to: r.to, groupBy: 'host_category' }),
        dealId ? Promise.resolve(null) : api.metrics({ ...base, from: r.from, to: r.to, groupBy: 'deal' }),
      ]);
      if (id !== req.current) return;
      setData({ totals: cur.totals, prev: prev.totals, days: cur.rows, kinds: kinds.rows, deals: deals ? deals.rows : null, at: new Date() });
    } catch {
      if (id === req.current) setFailed(true);
    } finally {
      clearTimeout(slowT);
      if (id === req.current) {
        setLoading(false);
        setSlow(false);
      }
    }
  };

  useEffect(() => {
    load();
  }, [range, dealId]);

  return { data, loading, failed, slow, reload: load, range: rangeFor(range) };
}

export function RangeSelect(props: { value: RangeKey; onChange: (k: RangeKey) => void }) {
  return (
    <div class="field-inline">
      <label for="range">Dates</label>
      <select id="range" value={props.value} onChange={(e) => props.onChange((e.target as HTMLSelectElement).value as RangeKey)}>
        {(Object.keys(RANGE_LABELS) as RangeKey[]).map((k) => (
          <option key={k} value={k}>
            {RANGE_LABELS[k]}
          </option>
        ))}
      </select>
      <span class="help">Days in UTC</span>
    </div>
  );
}
