// Home, "My offers on other shops" view (UX 4.1 advertiser view, SCOPE_U2 3.6, WP11): 6 numbers with change vs the
// previous period, claims per day, top offers, kinds of shops buyers came from. Data: /metrics?role=advertiser only
// (aggregated across shops; no shop names exist in the response). Merchant-facing words: "Publish offers".
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { advApi } from '../api/advertiser';
import type { AdvState } from '../api/advertiser/types';
import type { MetricsRow } from '../api/types';
import { RangeKey } from '../lib/dates';
import { fmtNum } from '../lib/format';
import { navigate } from '../lib/router';
import { AdvTiles, DayBars, RangeSelect, StoreKinds, useAdvNumbers } from '../ui/AdvStats';
import { Banner, Button, Card, Page, Skel } from '../ui/kit';
import { openOffer, openResults } from './MyOffers';

export function AdvertiserHome(props: { switcher: ComponentChildren }) {
  const [range, setRange] = useState<RangeKey>('30');
  const { data, loading, failed, slow, reload } = useAdvNumbers(range);
  const [st, setSt] = useState<AdvState | null>(null);

  useEffect(() => {
    advApi.state().then(setSt, () => {});
  }, []);

  const canCreate = !!st?.brand && st.brand.reviewStatus !== 'rejected' && st.brand.reviewStatus !== 'suspended';
  const primary = (
    <Button variant="primary" onClick={() => (canCreate ? openOffer(null) : navigate('/my-offers'))}>
      Create offer
    </Button>
  );
  const t = data?.totals;
  const empty = t && !t.serves && !t.claims && !t.redemptions;

  return (
    <Page title="Home" primary={primary}>
      {props.switcher}
      <div class="toolbar">
        <h2 class="h2">Your offers on other shops</h2>
        <RangeSelect value={range} onChange={setRange} />
      </div>
      {slow && <p class="help" role="status">Still loading. Your internet may be slow.</p>}

      {empty && !loading && (
        <Banner tone="info">
          {st && !st.brand ? (
            <>Your numbers will show here after buyers on other shops see your offer. Start by adding your brand details.</>
          ) : (
            <>No one saw your offers in these dates. Numbers show here after buyers on other shops see a live offer. Try a longer date range.</>
          )}
        </Banner>
      )}

      <AdvTiles totals={t ?? null} prev={data?.prev ?? null} currency={st?.currency ?? null} stale={loading} />

      {failed && (
        <Banner tone="critical" title="We couldn't load your numbers." action={<Button onClick={reload}>Try again</Button>}>
          {data ? `Showing what we had at ${data.at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.` : 'Your offers are safe.'}
        </Banner>
      )}

      <div class="grid-2-1">
        <DayBars days={data?.days ?? null} long={range !== '7'} />
        <TopOffers rows={data?.deals ?? null} failed={failed && !data} />
      </div>
      <StoreKinds rows={data ? data.kinds : failed ? [] : null} />
    </Page>
  );
}

function TopOffers(props: { rows: MetricsRow[] | null; failed: boolean }) {
  const rows = props.rows ? props.rows.slice(0, 3) : null;
  return (
    <Card title="Top offers" id="top">
      {!rows ? (
        props.failed ? (
          <p class="muted">Not loaded.</p>
        ) : (
          [0, 1, 2].map((i) => (
            <div class="brandrow" key={i} aria-hidden="true">
              <Skel w="60%" h={36} />
            </div>
          ))
        )
      ) : rows.length === 0 ? (
        <p class="muted">No offer was seen in these dates. Your offers buyers claim most will show here.</p>
      ) : (
        <ol class="plain">
          {rows.map((r) => (
            <li class="brandrow" key={r.key}>
              <span class="brand-info">
                <button type="button" class="linkish" onClick={() => openResults(r.key)}>
                  {r.label || 'Offer'}
                  <span class="sr-only"> results</span>
                </button>
                <span class="muted">
                  {fmtNum(r.claims)} {r.claims === 1 ? 'claim' : 'claims'}, {fmtNum(r.redemptions ?? 0)} used
                </span>
              </span>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}
