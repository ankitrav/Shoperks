// Results of one offer (SCOPE_U2 3.6 and 11, WP11): buyer expiry rule, this week's codes, 6 numbers, what happened
// after the claim (orders from Shoperks buyers, auto-apply share, days to use, reminders, expired unused), claims
// per day, kinds of shops, and the coupon test slot that WP21 fills (ui/LiftReportSlot.tsx).
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { advApi } from '../api/advertiser';
import type { AdvState, Offer } from '../api/advertiser/types';
import type { Metrics } from '../api/types';
import { RangeKey } from '../lib/dates';
import { fmtNum } from '../lib/format';
import { navigate } from '../lib/router';
import { AdvTiles, DayBars, RangeSelect, StoreKinds, ratePct, useAdvNumbers } from '../ui/AdvStats';
import { Badge, Banner, Button, Card, Page, Skel } from '../ui/kit';
import { LiftReportSlot } from '../ui/LiftReportSlot';
import { dealText, offerStatus, openOffer, viewingOffer } from './MyOffers';
import { AUTO_APPLY_AVAILABLE, REMINDERS_AVAILABLE } from '../lib/features';

const longDate = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export function OfferResults() {
  const id = viewingOffer();
  const [offer, setOffer] = useState<Offer | null>(null);
  const [st, setSt] = useState<AdvState | null>(null);
  const [loadErr, setLoadErr] = useState(false);
  const [range, setRange] = useState<RangeKey>('30');
  const nums = useAdvNumbers(range, id ?? undefined);

  const loadOffer = async () => {
    setLoadErr(false);
    try {
      const [s, list] = await Promise.all([advApi.state(), advApi.offers()]);
      const o = list.find((x) => x.id === id);
      if (!s.enabled || !o) {
        navigate('/my-offers', true);
        return;
      }
      setSt(s);
      setOffer(o);
    } catch {
      setLoadErr(true);
    }
  };

  useEffect(() => {
    if (!id) navigate('/my-offers', true);
    else loadOffer();
  }, []);

  const back = (
    <Button onClick={() => navigate('/my-offers')}>
      All offers
    </Button>
  );

  if (loadErr && !offer) {
    return (
      <Page title="Offer results" primary={back}>
        <Banner tone="critical" title="We couldn't load this offer" action={<Button onClick={loadOffer}>Try again</Button>}>
          Something went wrong on our side. Your offer is safe.
        </Banner>
      </Page>
    );
  }
  if (!offer) {
    return (
      <Page title="Offer results" primary={back}>
        <div class="card" aria-busy="true">
          <Skel w="40%" h={18} />
          <Skel h={14} class="mt" />
        </div>
        <AdvTiles totals={null} prev={null} currency={null} stale />
      </Page>
    );
  }

  const s = offerStatus(offer);
  const currency = st?.currency ?? offer.currency;
  const { data, loading, failed, slow } = nums;
  const t = data?.totals;
  const empty = t && !t.serves && !t.claims && !t.redemptions;

  return (
    <Page title={offer.title} primary={back}>
      <div class="status-line">
        <Badge tone={s.tone}>{s.text}</Badge> <span class="help">{dealText(offer)}</span>{' '}
        <button type="button" class="linkish" onClick={() => openOffer(offer.id)}>
          Edit offer
        </button>
      </div>

      <Card title="How buyers get your code" id="codes">
        <p>Every buyer gets at least {offer.validityDays} days to use their code.</p>
        <p class="mt">{codesLine(offer)}</p>
      </Card>

      <div class="toolbar">
        <h2 class="h2">Results</h2>
        <RangeSelect value={range} onChange={setRange} />
      </div>
      {slow && <p class="help" role="status">Still loading. Your internet may be slow.</p>}
      {empty && !loading && <Banner tone="info">No one saw this offer in these dates. Try a longer date range.</Banner>}

      <AdvTiles totals={t ?? null} prev={data?.prev ?? null} currency={currency} stale={loading} />
      {failed && (
        <Banner tone="critical" title="We couldn't load your numbers." action={<Button onClick={nums.reload}>Try again</Button>}>
          {data ? `Showing what we had at ${data.at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.` : 'Your offer is safe.'}
        </Banner>
      )}

      <div class="grid-2-1">
        <DayBars days={data?.days ?? null} long={range !== '7'} />
        <AfterClaim t={t ?? null} failed={failed && !data} />
      </div>
      <StoreKinds rows={data ? data.kinds : failed ? [] : null} />
      <LiftReportSlot offer={offer} from={nums.range.from} to={nums.range.to} currency={currency} />
    </Page>
  );
}

function codesLine(o: Offer): string {
  if (o.status === 'ended') return 'This offer has ended. Codes buyers already claimed keep working until they expire.';
  if (o.status === 'pending_review') return 'Shoperks checks this offer before buyers see it. We make codes after that.';
  if (!o.cohort) return 'We are making codes for this week. This takes about a minute.';
  return `Codes for this week: ${fmtNum(o.cohort.available)} left. Codes claimed this week work until ${longDate(o.cohort.expiresAt)}.`;
}

function Fact(props: { label: string; value: string; help?: ComponentChildren }) {
  return (
    <div>
      <dt>
        {props.label}
        {props.help && <span class="help">{props.help}</span>}
      </dt>
      <dd>{props.value}</dd>
    </div>
  );
}

function AfterClaim(props: { t: Metrics | null; failed: boolean }) {
  const t = props.t;
  if (!t) {
    return (
      <Card title="After the claim" id="after">
        {props.failed ? <p class="muted">Not loaded.</p> : <Skel h={160} />}
      </Card>
    );
  }
  const days = t.daysToRedeem;
  return (
    <Card title="After the claim" id="after">
      <dl class="facts">
        <Fact label="Orders from Shoperks buyers" value={fmtNum(t.attributedOrders ?? 0)}
          help="Paid orders on your store that came from a Shoperks link or code within 30 days." />
        {AUTO_APPLY_AVAILABLE && <Fact label="Opened your store with the code applied" value={ratePct(t.autoApplyShare)}
          help="Of buyers who visited your store from Shoperks." />}
        <Fact label="Typical days to use the code" value={days === null || days === undefined ? '-' : `${days} ${days === 1 ? 'day' : 'days'}`}
          help="Half of the buyers who used a code did so within this many days of claiming it." />
        {REMINDERS_AVAILABLE && <Fact label="Reminder emails sent" value={fmtNum(t.remindersSent ?? 0)} help="Only to buyers who asked for one, a few days before the code expires." />}
        {REMINDERS_AVAILABLE && <Fact label="Used after a reminder" value={`${fmtNum(t.redeemedAfterReminder ?? 0)} (${ratePct(t.redeemedAfterReminderRate)})`}
          help="Used after the reminder arrived. That does not prove the reminder caused it." />}
        <Fact label="Codes that expired unused" value={`${fmtNum(t.expiredUnused ?? 0)} of ${fmtNum(t.expiredClaims ?? 0)}`} />
      </dl>
    </Card>
  );
}
