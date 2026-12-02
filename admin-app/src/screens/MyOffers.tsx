// My offers (UX 4.3, SCOPE_U2 3.3): turn on Publish offers, discount permission, brand summary, offer list with
// filter tabs and optimistic pause/resume. Merchant-facing words: "Publish offers", never "advertiser".
import { useEffect, useState } from 'preact/hooks';
import { advApi } from '../api/advertiser';
import type { AdvState, Offer } from '../api/advertiser/types';
import { fmtNum } from '../lib/format';
import { navigate } from '../lib/router';
import { catLabel, toast, useApp } from '../store';
import { Badge, Banner, BrandMark, Button, Card, Page, Skel, Tone } from '../ui/kit';
import { ScopeBanner, TurnOnPublish } from '../ui/TurnOnPublish';

// Offer being edited (null = new). Kept in memory: a reload of the edit page goes back to the list.
let editing: string | null = null;
export const editingOffer = () => editing;
export function openOffer(id: string | null) {
  editing = id;
  navigate('/my-offers/offer');
}

// WP11: offer whose results page is open (same in-memory pattern: a reload of that page goes back to the list).
let viewing: string | null = null;
export const viewingOffer = () => viewing;
export function openResults(id: string) {
  viewing = id;
  navigate('/my-offers/results');
}

export function money(n: number, currency: string | null): string {
  try {
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency: currency || 'INR', maximumFractionDigits: n % 1 ? 2 : 0 }).format(n);
  } catch {
    return `${currency || ''} ${n}`.trim();
  }
}

export function dealText(o: Pick<Offer, 'discountType' | 'discountValue' | 'redeemMinSubtotal' | 'currency'>): string {
  const v = o.discountType === 'percentage' ? `${o.discountValue}% off` : `${money(o.discountValue, o.currency)} off`;
  return o.redeemMinSubtotal > 0 ? `${v} on orders over ${money(o.redeemMinSubtotal, o.currency)}` : v;
}

export function offerStatus(o: Offer): { tone: Tone; text: string } {
  switch (o.status) {
    case 'pending_review':
      return { tone: 'info', text: 'Waiting for review' };
    case 'paused':
      return { tone: 'neutral', text: 'Paused' };
    case 'ended':
      return { tone: 'neutral', text: 'Ended' };
  }
  if (o.claimed >= o.maxClaims) return { tone: 'warning', text: 'Coupons used up' };
  if (!o.pool.available && !o.pool.assigned && !o.claimed) return { tone: 'info', text: 'Making codes' };
  return { tone: 'success', text: 'Live' };
}

const REVIEW: Record<string, { tone: Tone; text: string }> = {
  pending: { tone: 'info', text: 'Waiting for review' },
  approved: { tone: 'success', text: 'Approved' },
  rejected: { tone: 'critical', text: 'Not approved' },
  suspended: { tone: 'critical', text: 'Suspended' },
};

type Tab = 'all' | 'live' | 'paused' | 'ended';
const TABS: { id: Tab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'live', label: 'Live' },
  { id: 'paused', label: 'Paused' },
  { id: 'ended', label: 'Ended' },
];
const inTab = (o: Offer, t: Tab) => t === 'all' || (t === 'live' ? o.status === 'live' || o.status === 'pending_review' : o.status === t);

export function MyOffers() {
  const app = useApp();
  const [st, setSt] = useState<AdvState | null>(null);
  const [offers, setOffers] = useState<Offer[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [tab, setTab] = useState<Tab>('all');
  const [rowErr, setRowErr] = useState<string | null>(null);

  const load = async () => {
    setFailed(false);
    try {
      const s = await advApi.state();
      setSt(s);
      setOffers(s.enabled ? await advApi.offers() : []);
    } catch {
      setFailed(true);
    }
  };

  useEffect(() => {
    load();
    app.loadCategories().catch(() => {});
  }, []);

  const brand = st?.brand;
  const canCreate = !!st?.enabled && !!brand && brand.reviewStatus !== 'rejected' && brand.reviewStatus !== 'suspended';

  const toggle = async (o: Offer) => {
    const action = o.status === 'paused' ? 'resume' : 'pause';
    const before = offers;
    setRowErr(null);
    setOffers((l) => l && l.map((x) => (x.id === o.id ? { ...x, status: action === 'pause' ? 'paused' : 'live' } : x)));
    try {
      const n = await advApi.offerAction(o.id, action);
      setOffers((l) => l && l.map((x) => (x.id === o.id ? n : x)));
      toast(action === 'pause' ? 'Offer paused' : 'Offer is live again', {
        action: 'Undo',
        onAction: async () => {
          try {
            const back = await advApi.offerAction(o.id, action === 'pause' ? 'resume' : 'pause');
            setOffers((l) => l && l.map((x) => (x.id === o.id ? back : x)));
          } catch {
            toast("We couldn't undo that. Try again.", { error: true });
          }
        },
      });
    } catch {
      setOffers(before);
      setRowErr(o.id);
    }
  };

  const primary = st?.enabled ? (
    <Button variant="primary" disabled={!canCreate} onClick={() => openOffer(null)}>
      Create offer
    </Button>
  ) : null;

  if (failed && !st) {
    return (
      <Page title="My offers">
        <Banner tone="critical" title="We couldn't load your offers" action={<Button onClick={load}>Try again</Button>}>
          Something went wrong on our side. Your offers are safe.
        </Banner>
      </Page>
    );
  }

  if (!st) {
    return (
      <Page title="My offers">
        <div class="card" aria-busy="true">
          <Skel w="30%" h={18} />
          {[0, 1, 2].map((i) => (
            <Skel key={i} h={44} class="mt" />
          ))}
        </div>
      </Page>
    );
  }

  if (!st.enabled) {
    return (
      <Page title="My offers">
        <p class="lead">Turn on Publish offers to show your deals to buyers on other shops.</p>
        <TurnOnPublish
          onDone={async () => {
            await app.reloadBoot();
            await load();
            navigate('/my-offers/brand');
          }}
        />
      </Page>
    );
  }

  const shown = (offers || []).filter((o) => inTab(o, tab));
  const review = brand ? REVIEW[brand.reviewStatus] : null;

  return (
    <Page title="My offers" primary={primary}>
      {st.scopes.missing.length > 0 && <ScopeBanner onGranted={load} />}

      {!brand ? (
        <Card title="Your brand" id="brand">
          <p>Tell buyers on other shops who you are. It takes about a minute.</p>
          <p class="mt">
            <Button variant="primary" onClick={() => navigate('/my-offers/brand')}>
              Add brand details
            </Button>
          </p>
        </Card>
      ) : (
        <Card
          title="Your brand"
          id="brand"
          aside={
            <Button onClick={() => navigate('/my-offers/brand')}>
              Edit<span class="sr-only"> brand details</span>
            </Button>
          }
        >
          <div class="brandrow brandrow-full">
            <BrandMark name={brand.name} logo={brand.logo || null} />
            <div class="brand-info">
              <strong>{brand.name}</strong>
              <span class="help">{brand.categories.map((c) => catLabel(app.categories, c)).join(', ')}</span>
            </div>
            {review && <Badge tone={review.tone}>{review.text}</Badge>}
          </div>
          {brand.reviewStatus === 'pending' && <p class="help mt">Shoperks checks your first offer before buyers see it.</p>}
          {(brand.reviewStatus === 'rejected' || brand.reviewStatus === 'suspended') && (
            <p class="help mt">Your offers are not showing. Email us at shoperks.tech@gmail.com and we'll tell you why.</p>
          )}
        </Card>
      )}

      <Card title="Offers" id="offers">
        {offers && offers.length > 0 && (
          <div class="tabs" role="tablist" aria-label="Filter offers">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id ? 'true' : 'false'}
                class={'tab' + (tab === t.id ? ' tab-on' : '')}
                onClick={() => setTab(t.id)}
              >
                {t.label} ({offers.filter((o) => inTab(o, t.id)).length})
              </button>
            ))}
          </div>
        )}
        {!offers ? (
          [0, 1, 2].map((i) => <Skel key={i} h={44} class="mt" />)
        ) : offers.length === 0 ? (
          <div class="empty">
            <p>No offers yet. Most shops start with 10% off.</p>
            <p class="mt">
              <Button variant="primary" disabled={!canCreate} onClick={() => openOffer(null)}>
                Create my first offer
              </Button>
            </p>
            {!brand && <p class="help mt">Add your brand details first.</p>}
          </div>
        ) : shown.length === 0 ? (
          <p class="mt muted">No offers here.</p>
        ) : (
          <ul class="plain offer-list">
            {shown.map((o) => {
              const s = offerStatus(o);
              return (
                <li key={o.id} class="offer-row">
                  <div class="offer-main">
                    <button type="button" class="linkish" aria-label={`Edit ${o.title}`} onClick={() => openOffer(o.id)}>
                      {o.title}
                    </button>
                    <span class="help">{dealText(o)}</span>
                    {o.pendingReview && <span class="help">New wording waiting for review</span>}
                  </div>
                  <Badge tone={s.tone}>{s.text}</Badge>
                  <span class="offer-num">
                    <span class="muted">Claimed </span>
                    {fmtNum(o.claimed)} of {fmtNum(o.maxClaims)}
                  </span>
                  <span class="offer-num">
                    <span class="muted">Used </span>
                    {fmtNum(o.pool.redeemed)}
                  </span>
                  <span class="offer-act">
                    {o.status !== 'pending_review' && (
                      <Button onClick={() => openResults(o.id)}>
                        Results<span class="sr-only"> for {o.title}</span>
                      </Button>
                    )}
                    {o.status !== 'ended' && (
                      <Button onClick={() => toggle(o)}>
                        {o.status === 'paused' ? 'Resume' : 'Pause'}
                        <span class="sr-only"> {o.title}</span>
                      </Button>
                    )}
                  </span>
                  {rowErr === o.id && (
                    <p class="err offer-err" role="alert">
                      We couldn't change this offer. Try again.
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </Page>
  );
}
