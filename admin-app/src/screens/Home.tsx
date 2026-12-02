// Home: banner health, setup progress, 4 numbers (U1), claims chart, top partner offers.
// WP11: with Publish offers on, a view switch "On my store" / "My offers on other shops" (UX 4.1); the second view is
// screens/AdvertiserHome.tsx.
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { api } from '../api';
import type { Metrics, MetricsRow } from '../api/types';
import { RANGE_LABELS, RangeKey, rangeFor, shortDay } from '../lib/dates';
import { change, editorUrl, fmtNum, fmtPct, pct } from '../lib/format';
import { HEALTH_TEXT, bannerHealth } from '../lib/health';
import { navigate } from '../lib/router';
import { toast, useApp } from '../store';
import { AppLink, Badge, Banner, BrandMark, Button, Card, ExtLink, Page, Skel } from '../ui/kit';
import { TermsCard } from '../ui/TermsCard';
import { AdvertiserHome } from './AdvertiserHome';

interface Data {
  totals: Metrics;
  prev: Metrics | null;
  days: MetricsRow[] | null;
  brands: MetricsRow[] | null;
  at: Date;
}

type View = 'store' | 'offers';

export function Home() {
  const { boot } = useApp();
  // Publish-offers-only merchants (Show offers setup not finished) land on their offers view.
  const [view, setView] = useState<View>(boot.roles.advertiser && boot.onboarding.step < 3 ? 'offers' : 'store');
  const switcher = boot.roles.advertiser ? <ViewSwitch view={view} onChange={setView} /> : null;
  return view === 'offers' && boot.roles.advertiser ? <AdvertiserHome switcher={switcher} /> : <StoreHome switcher={switcher} />;
}

function ViewSwitch(props: { view: View; onChange: (v: View) => void }) {
  const opts: [View, string][] = [['store', 'On my store'], ['offers', 'My offers on other shops']];
  return (
    <div class="viewswitch" role="group" aria-label="Show numbers for">
      {opts.map(([v, label]) => (
        <button key={v} type="button" class={'tab' + (props.view === v ? ' tab-on' : '')} aria-pressed={props.view === v ? 'true' : 'false'}
          onClick={() => props.onChange(v)}>
          {label}
        </button>
      ))}
    </div>
  );
}

function StoreHome(props: { switcher: ComponentChildren }) {
  const { boot, setBoot } = useApp();
  const [range, setRange] = useState<RangeKey>('30');
  // Last 30 days renders instantly from the bootstrap summary (one request on first paint).
  const [data, setData] = useState<Data | null>({ totals: boot.summary30d, prev: null, days: null, brands: null, at: new Date() });
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [slow, setSlow] = useState(false);
  const reqId = useRef(0);

  const load = async (key: RangeKey) => {
    const id = ++reqId.current;
    setLoading(true);
    setFailed(false);
    setSlow(false);
    const slowT = setTimeout(() => id === reqId.current && setSlow(true), 4000);
    const r = rangeFor(key);
    try {
      const [cur, prev, brands] = await Promise.all([
        api.metrics({ role: 'host', from: r.from, to: r.to, groupBy: 'day' }),
        api.metrics({ role: 'host', from: r.prevFrom, to: r.prevTo, groupBy: 'day' }),
        api.metrics({ role: 'host', from: r.from, to: r.to, groupBy: 'brand' }),
      ]);
      if (id !== reqId.current) return;
      setData({ totals: cur.totals, prev: prev.totals, days: cur.rows, brands: brands.rows, at: new Date() });
    } catch {
      if (id !== reqId.current) return;
      setFailed(true); // keep last good data visible
    } finally {
      clearTimeout(slowT);
      if (id === reqId.current) {
        setLoading(false);
        setSlow(false);
      }
    }
  };

  useEffect(() => {
    load(range);
  }, [range]);

  const step = boot.onboarding.step;
  const health = bannerHealth(boot);
  const off = !boot.settings.offersEnabled;
  const neverHadData = boot.summary30d.impressions === 0 && health !== 'live';

  const turnOn = async () => {
    setBoot((b) => ({ ...b, settings: { ...b.settings, offersEnabled: true } }));
    try {
      const s = await api.putSettings({ offersEnabled: true });
      setBoot((b) => ({ ...b, settings: s }));
      toast('Partner offers are on');
    } catch {
      setBoot((b) => ({ ...b, settings: { ...b.settings, offersEnabled: false } }));
      toast("Couldn't turn on offers. Try again.", { error: true });
    }
  };

  const primary =
    step < 3 ? (
      <Button variant="primary" onClick={() => navigate('/onboarding')}>
        Finish setup
      </Button>
    ) : (
      <Button variant="primary" onClick={() => navigate('/offers')}>
        Choose partner shops
      </Button>
    );

  const t = data?.totals;
  const empty = t && t.impressions === 0 && t.clicks === 0 && t.claims === 0;

  return (
    <Page title="Home" primary={primary}>
      {props.switcher}
      {step < 3 && (
        <Card title={`Finish setup (${3 - step} ${3 - step === 1 ? 'step' : 'steps'} left)`} class="card-setup">
          <ol class="checklist">
            <li class={step > 1 ? 'done' : ''}>
              <span class="check" aria-hidden="true">{step > 1 ? '✓' : '1'}</span>
              Tell us what you sell {step > 1 && <span class="sr-only">(done)</span>}
            </li>
            <li class={boot.onboarding.blockSeen ? 'done' : ''}>
              <span class="check" aria-hidden="true">{boot.onboarding.blockSeen ? '✓' : '2'}</span>
              Add the banner to your Thank You page {boot.onboarding.blockSeen && <span class="sr-only">(done)</span>}
            </li>
          </ol>
        </Card>
      )}

      {off ? (
        <Banner tone="warning" title="Partner offers are off" action={<Button onClick={turnOn}>Turn on</Button>}>
          Your banner is hidden. Buyers see your normal Thank You page.
        </Banner>
      ) : health === 'missing' ? (
        <Banner tone="warning" title={HEALTH_TEXT.missing} action={<ExtLink href={editorUrl(boot.shop.domain)}>Add it back (1 minute)</ExtLink>} />
      ) : step === 3 ? (
        <div class="health card">
          <Badge tone={health === 'live' ? 'success' : health === 'waiting' ? 'info' : 'attention'}>
            {health === 'live' ? 'Live' : health === 'waiting' ? 'Waiting' : 'Not added'}
          </Badge>
          <span>{HEALTH_TEXT[health]}</span>
          {health === 'not_added' && <ExtLink href={editorUrl(boot.shop.domain)}>Add it now</ExtLink>}
        </div>
      ) : null}

      <div class="toolbar">
        <h2 class="h2">Your numbers</h2>
        <div class="field-inline">
          <label for="range">Dates</label>
          <select id="range" value={range} onChange={(e) => setRange((e.target as HTMLSelectElement).value as RangeKey)}>
            {(Object.keys(RANGE_LABELS) as RangeKey[]).map((k) => (
              <option key={k} value={k}>
                {RANGE_LABELS[k]}
              </option>
            ))}
          </select>
          <span class="help">Days in UTC</span>
        </div>
      </div>
      {slow && <p class="help" role="status">Still loading. Your internet may be slow.</p>}

      {empty && !loading && (
        <Banner tone="info">
          {neverHadData ? (
            <>Your numbers will show here after your first order with the banner. Tip: place a test order.</>
          ) : (
            <>No activity in this period. Try a longer date range.</>
          )}
        </Banner>
      )}

      <Tiles totals={t} prev={data?.prev ?? null} days={data?.days ?? null} stale={loading && (data?.days == null || range !== '30')} />

      {/* Below the tiles so a late error does not push content down (CLS). */}
      {failed && (
        <Banner tone="critical" title="We couldn't load your numbers." action={<Button onClick={() => load(range)}>Try again</Button>}>
          {data && `Showing what we had at ${data.at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`}
        </Banner>
      )}

      <div class="grid-2-1">
        <ClaimsChart days={data?.days ?? null} long={range !== '7'} />
        <TopBrands rows={data?.brands ?? null} />
      </div>
      <TermsCard />
    </Page>
  );
}

function Tiles(props: { totals?: Metrics; prev: Metrics | null; days: MetricsRow[] | null; stale: boolean }) {
  const t = props.totals;
  const p = props.prev;
  const rate = t ? pct(t.claims, t.clicks) : null;
  const prevRate = p ? pct(p.claims, p.clicks) : null;
  const tiles: { label: string; value: string; ch: ReturnType<typeof change>; help?: string; key: keyof Metrics | 'rate' }[] = t
    ? [
        { key: 'impressions', label: 'Saw the banner', value: fmtNum(t.impressions), ch: change(t.impressions, p?.impressions) },
        { key: 'clicks', label: 'Clicked', value: fmtNum(t.clicks), ch: change(t.clicks, p?.clicks) },
        { key: 'claims', label: 'Claimed a coupon', value: fmtNum(t.claims), ch: change(t.claims, p?.claims) },
        {
          key: 'rate',
          label: 'Claim rate',
          value: fmtPct(rate),
          ch: rate !== null && prevRate ? change(rate, prevRate) : null,
          help: 'Out of 100 buyers who opened your rewards page, how many claimed a coupon.',
        },
      ]
    : [];
  return (
    <ul class="tiles-metrics" aria-busy={props.stale ? 'true' : 'false'}>
      {t
        ? tiles.map((x) => (
            <li class="card metric" key={x.key}>
              <p class="metric-label">
                {x.label}
              </p>
              <p class="metric-value">{x.value}</p>
              <p class={'metric-change ' + (x.ch ? 'ch-' + x.ch.dir : '')}>
                {x.ch ? (
                  <>
                    <span aria-hidden="true">{x.ch.dir === 'up' ? '↑ ' : x.ch.dir === 'down' ? '↓ ' : ''}</span>
                    {x.ch.text}
                  </>
                ) : (
                  <span class="muted">{props.stale ? ' ' : 'No earlier data to compare'}</span>
                )}
              </p>
              <Spark days={props.days} k={x.key} />
              {x.help && <p class="help-inline">{x.help}</p>}
            </li>
          ))
        : [0, 1, 2, 3].map((i) => (
            <li class="card metric" key={i} aria-hidden="true">
              <Skel w="50%" />
              <Skel w="40%" h={28} class="mt" />
              <Skel w="70%" class="mt" />
              <Skel h={28} class="mt" />
            </li>
          ))}
    </ul>
  );
}

function Spark(props: { days: MetricsRow[] | null; k: keyof Metrics | 'rate' }) {
  if (!props.days || props.days.length < 2) return <span class="spark" aria-hidden="true" />;
  const vals = props.days.map((d) => (props.k === 'rate' ? pct(d.claims, d.clicks) ?? 0 : (d[props.k] as number) || 0));
  const max = Math.max(...vals, 1);
  const pts = vals.map((v, i) => `${((i / (vals.length - 1)) * 100).toFixed(1)},${(28 - (v / max) * 26).toFixed(1)}`).join(' ');
  return (
    <svg class="spark" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={pts} fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke" />
    </svg>
  );
}

function ClaimsChart(props: { days: MetricsRow[] | null; long: boolean }) {
  const days = props.days;
  if (!days) {
    return (
      <Card title="Coupons claimed" id="chart">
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
  const labelEvery = n <= 7 ? 1 : n <= 31 ? 7 : 15;
  const total = days.reduce((s, d) => s + d.claims, 0);
  const summary =
    total === 0
      ? 'No coupons claimed in this period.'
      : `Claims went from ${days[0].claims} to ${days[n - 1].claims} in this period. ${fmtNum(total)} in total, most on ${shortDay(
          days.reduce((a, b) => (b.claims > a.claims ? b : a)).key,
          true,
        )}.`;
  return (
    <Card title="Coupons claimed" id="chart">
      <p class="sub">{summary}</p>
      <svg class="chart" viewBox={`0 0 ${W} ${H + 22}`} role="img" aria-label={summary}>
        {days.map((d, i) => {
          const h = Math.max((d.claims / max) * H, d.claims > 0 ? 2 : 0);
          return (
            <g key={d.key}>
              <rect x={i * bw + bw * 0.15} y={H - h} width={bw * 0.7} height={h} rx={Math.min(3, bw * 0.2)} class="bar" />
              {i % labelEvery === 0 && (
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
            <caption class="sr-only">Coupons claimed per day (UTC)</caption>
            <thead>
              <tr>
                <th scope="col">Day</th>
                <th scope="col">Saw the banner</th>
                <th scope="col">Clicked</th>
                <th scope="col">Claimed</th>
              </tr>
            </thead>
            <tbody>
              {days.map((d) => (
                <tr key={d.key}>
                  <th scope="row">{shortDay(d.key, true)}</th>
                  <td>{fmtNum(d.impressions)}</td>
                  <td>{fmtNum(d.clicks)}</td>
                  <td>{fmtNum(d.claims)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </Card>
  );
}

function TopBrands(props: { rows: MetricsRow[] | null }) {
  const rows = props.rows ? [...props.rows].sort((a, b) => b.claims - a.claims).slice(0, 3) : null;
  return (
    <Card title="Top partner offers" id="top">
      {!rows ? (
        [0, 1, 2].map((i) => (
          <div class="brandrow" key={i} aria-hidden="true">
            <Skel w="36px" h={36} />
            <Skel w="60%" />
          </div>
        ))
      ) : rows.length === 0 ? (
        <p class="muted">No coupons claimed yet. Partner offers your buyers claim most will show here.</p>
      ) : (
        <ol class="plain">
          {rows.map((r) => (
            <li class="brandrow" key={r.key}>
              <BrandMark name={r.label || r.key} />
              <span>
                <strong>{r.label || r.key}</strong>
                <span class="muted block">
                  {fmtNum(r.claims)} {r.claims === 1 ? 'claim' : 'claims'}
                </span>
              </span>
            </li>
          ))}
        </ol>
      )}
      <p class="mt">
        <AppLink to="/offers">See all partner shops</AppLink>
      </p>
    </Card>
  );
}

export function HomeSkeleton() {
  return (
    <main class="page" aria-busy="true">
      <h1 class="sr-only">Loading Shoperks</h1>
      <div class="page-head">
        <Skel w="120px" h={28} />
      </div>
      <div class="health card">
        <Skel w="60%" />
      </div>
      <div class="toolbar">
        <Skel w="140px" h={20} />
      </div>
      <ul class="tiles-metrics">
        {[0, 1, 2, 3].map((i) => (
          <li class="card metric" key={i}>
            <Skel w="50%" />
            <Skel w="40%" h={28} class="mt" />
            <Skel w="70%" class="mt" />
            <Skel h={28} class="mt" />
          </li>
        ))}
      </ul>
    </main>
  );
}
