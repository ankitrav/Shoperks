// Create / edit offer (UX 4.4 refreshed by SCOPE_U2 3.3 and 4.3): sensible defaults (10% off, no minimum,
// 21 validity days, 200 coupons, ends in 30 days, lift test on once it is available), discount guidance from public sources only,
// live preview, versioning note, pause / resume / end.
import type { ComponentChildren } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { advApi } from '../api/advertiser';
import type { AdvState, DiscountType, Guidance, Offer, OfferInput } from '../api/advertiser/types';
import { ApiError } from '../api/types';
import { LIFT_TEST_AVAILABLE } from '../lib/features';
import { navigate } from '../lib/router';
import { catLabel, toast, useApp } from '../store';
import { Badge, Banner, Button, Card, ExtLink, Page, Skel } from '../ui/kit';
import { dealText, editingOffer, money, offerStatus } from './MyOffers';

const DAY = 86_400_000;
const dateIn = (days: number) => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);
const VALIDITY = Array.from({ length: 17 }, (_, i) => 14 + i);

interface F {
  type: DiscountType;
  value: string;
  title: string;
  titleTouched: boolean;
  hasMin: boolean;
  min: string;
  validityDays: number;
  endsAt: string;
  maxClaims: string;
  prefix: string;
  liftTest: boolean;
}

function fromOffer(o: Offer): F {
  return {
    // A title change waiting for review is shown, so saving again keeps it (review U2 H1).
    type: o.discountType, value: String(o.discountValue), title: String(o.pendingReview?.fields.title ?? o.title), titleTouched: true, hasMin: o.redeemMinSubtotal > 0,
    min: o.redeemMinSubtotal > 0 ? String(o.redeemMinSubtotal) : '', validityDays: o.validityDays, endsAt: o.endsAt.slice(0, 10),
    maxClaims: String(o.maxClaims), prefix: o.codePrefix || '', liftTest: o.liftTest,
  };
}

const NEW: F = {
  type: 'percentage', value: '10', title: '', titleTouched: false, hasMin: false, min: '', validityDays: 21,
  endsAt: dateIn(30), maxClaims: '200', prefix: '', liftTest: LIFT_TEST_AVAILABLE,
};

function autoTitle(f: F, brand: string, currency: string | null): string {
  const v = Number(f.value);
  if (!(v > 0)) return '';
  const deal = f.type === 'percentage' ? `${v}% off` : `${money(v, currency)} off`;
  const t = `${deal} at ${brand}`;
  return t.length <= 40 ? t : deal;
}

type Errors = Partial<Record<'value' | 'title' | 'min' | 'endsAt' | 'maxClaims' | 'prefix', string>>;

function validate(f: F, claimed: number): Errors {
  const e: Errors = {};
  const v = Number(f.value);
  if (f.value.trim() === '' || !Number.isFinite(v)) e.value = 'Enter the discount.';
  else if (f.type === 'percentage' && (v < 1 || v > 90)) e.value = 'Enter a number between 1 and 90.';
  else if (f.type === 'fixed_amount' && (v <= 0 || v > 1_000_000)) e.value = 'Enter an amount above 0.';
  else if (Math.round(v * 100) !== v * 100) e.value = 'Use at most 2 decimals.';
  const t = f.title.trim();
  if (t.length < 3 || t.length > 40) e.title = 'Use 3 to 40 characters.';
  if (f.hasMin) {
    const m = Number(f.min);
    if (f.min.trim() === '' || !Number.isFinite(m) || m <= 0) e.min = 'Enter the minimum order amount, or pick No minimum.';
  }
  const end = Date.parse(f.endsAt + 'T23:59:59Z');
  if (!Number.isFinite(end) || end <= Date.now() + DAY) e.endsAt = 'Pick a date at least 2 days from today.';
  else if (end > Date.now() + 365 * DAY) e.endsAt = 'Pick a date within the next 12 months.';
  const c = Number(f.maxClaims);
  if (!Number.isInteger(c) || c < 1 || c > 100_000) e.maxClaims = 'Enter a whole number between 1 and 100,000.';
  else if (c < claimed) e.maxClaims = `Buyers already claimed ${claimed}. Enter ${claimed} or more.`;
  if (f.prefix && !/^[A-Z0-9]{2,6}$/.test(f.prefix)) e.prefix = 'Use 2 to 6 letters or numbers, or leave it empty.';
  return e;
}

function toInput(f: F): Required<Omit<OfferInput, 'description'>> {
  return {
    title: f.title.trim(), discountType: f.type, discountValue: Number(f.value), redeemMinSubtotal: f.hasMin ? Number(f.min) : 0,
    endsAt: f.endsAt, validityDays: f.validityDays, maxClaims: Number(f.maxClaims), codePrefix: f.prefix || null, liftTest: LIFT_TEST_AVAILABLE && f.liftTest,
  };
}

function Field(props: { id: string; label: string; error?: string; help?: string; children: ComponentChildren }) {
  return (
    <div class="field mt">
      <label for={props.id}>{props.label}</label>
      {props.children}
      {props.help && <span class="help" id={props.id + '-help'}>{props.help}</span>}
      {props.error && (
        <span class="err" id={props.id + '-err'}>
          {props.error}
        </span>
      )}
    </div>
  );
}

const desc = (id: string, e: Errors, k: keyof Errors, help = false) =>
  [help ? id + '-help' : '', e[k] ? id + '-err' : ''].filter(Boolean).join(' ') || undefined;

export function OfferForm() {
  const app = useApp();
  const id = editingOffer();
  const [st, setSt] = useState<AdvState | null>(null);
  const [offer, setOffer] = useState<Offer | null>(null);
  const [f, setF] = useState<F>(NEW);
  const [errors, setErrors] = useState<Errors>({});
  const [guidance, setGuidance] = useState<Guidance | null>(null);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState<'pause' | 'resume' | 'end' | null>(null);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [loadErr, setLoadErr] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const s = await advApi.state();
        if (!s.enabled || !s.brand) {
          navigate('/my-offers', true);
          return;
        }
        setSt(s);
        if (id) {
          const o = (await advApi.offers()).find((x) => x.id === id);
          if (!o) {
            navigate('/my-offers', true);
            return;
          }
          setOffer(o);
          setF(fromOffer(o));
        }
        advApi.guidance().then(setGuidance, () => setGuidance(null));
      } catch {
        setLoadErr(true);
      }
    })();
    app.loadCategories().catch(() => {});
  }, []);

  const currency = st?.currency || 'INR';
  const brandName = st?.brand?.name || 'your shop';
  const title = f.titleTouched ? f.title : autoTitle(f, brandName, currency);
  const form = { ...f, title };
  const set = (p: Partial<F>) => setF((x) => ({ ...x, ...p }));
  const v = Number(f.value);
  const ended = offer?.status === 'ended';
  const versioned = !!offer && (f.type !== offer.discountType || Number(f.value) !== offer.discountValue ||
    (f.hasMin ? Number(f.min) : 0) !== offer.redeemMinSubtotal);
  const preview = useMemo(() => ({ discountType: f.type, discountValue: v > 0 ? v : 0, redeemMinSubtotal: f.hasMin && Number(f.min) > 0 ? Number(f.min) : 0, currency }),
    [f.type, v, f.hasMin, f.min, currency]);

  const submit = async () => {
    const e = validate(form, offer?.claimed ?? 0);
    setErrors(e);
    const first = Object.keys(e)[0];
    if (first) {
      document.getElementById('f-' + first)?.focus();
      return;
    }
    setSaving(true);
    setErr(null);
    try {
      const input = toInput(form);
      if (!offer) {
        const o = await advApi.createOffer(input);
        toast(o.status === 'pending_review' ? 'Offer saved. Shoperks checks the wording before it shows (usually within a day).' : 'Offer published. Making codes now (about a minute).');
      } else {
        const o = await advApi.updateOffer(offer.id, input);
        toast(o.pendingReview ? 'Saved. The new wording shows after a quick check by Shoperks.' : o.id !== offer.id ? 'Saved as a new version' : 'Saved');
      }
      navigate('/my-offers');
    } catch (x) {
      const code = x instanceof ApiError ? x.code : '';
      setErr(code === 'offer_replaced' ? 'This offer was changed somewhere else. Open it again from My offers.'
        : code === 'brand_required' ? 'Add your brand details first.'
        : code === 'brand_not_allowed' ? 'Your brand is not approved, so offers cannot be published.'
        : 'Something went wrong on our side. Your changes are still here. Try again.');
    } finally {
      setSaving(false);
    }
  };

  const act = async (a: 'pause' | 'resume' | 'end') => {
    if (!offer) return;
    setBusy(a);
    setErr(null);
    try {
      const o = await advApi.offerAction(offer.id, a);
      setOffer(o);
      setConfirmEnd(false);
      toast(a === 'pause' ? 'Offer paused' : a === 'resume' ? 'Offer is live again' : 'Offer ended');
      if (a === 'end') navigate('/my-offers');
    } catch {
      setErr("We couldn't change this offer. Try again.");
    } finally {
      setBusy(null);
    }
  };

  if (loadErr) {
    return (
      <Page title="Offer">
        <Banner tone="critical" title="We couldn't load this offer" action={<Button onClick={() => navigate('/my-offers')}>Back to My offers</Button>} />
      </Page>
    );
  }
  if (!st) {
    return (
      <Page title={id ? 'Edit offer' : 'Create offer'}>
        <div class="card" aria-busy="true">
          <Skel w="40%" h={18} />
          <Skel h={36} class="mt" />
          <Skel h={36} class="mt" />
        </div>
      </Page>
    );
  }

  const s = offer ? offerStatus(offer) : null;
  const pct = f.type === 'percentage';
  const example = pct ? (1000 * v) / 100 : v;

  return (
    <Page title={offer ? 'Edit offer' : 'Create offer'}>
      {err && <Banner tone="critical" title={err} />}
      {offer && (
        <div class="row-wrap status-line">
          {s && <Badge tone={s.tone}>{s.text}</Badge>}
          <span class="help">Version {offer.version}. Claimed {offer.claimed} of {offer.maxClaims}.</span>
        </div>
      )}
      <div class="grid-2-1">
        <div class="stack">
          <Card title="What's the deal?" id="deal">
            <fieldset class="radios" disabled={ended}>
              <legend class="sr-only">Discount type</legend>
              <label class="checkline" for="t-pct">
                <input type="radio" id="t-pct" name="dtype" checked={pct} onChange={() => set({ type: 'percentage' })} />
                <span>Percent off</span>
              </label>
              <label class="checkline" for="t-amt">
                <input type="radio" id="t-amt" name="dtype" checked={!pct} onChange={() => set({ type: 'fixed_amount' })} />
                <span>Amount off</span>
              </label>
            </fieldset>
            <Field id="f-value" label={pct ? 'Discount (%)' : `Discount (${currency})`} error={errors.value}>
              <input id="f-value" type="number" inputMode="decimal" min={pct ? 1 : 0} max={pct ? 90 : undefined} step="any" value={f.value}
                disabled={ended} aria-invalid={errors.value ? 'true' : undefined} aria-describedby={desc('f-value', errors, 'value') || 'f-value-ex'}
                onInput={(e) => set({ value: (e.target as HTMLInputElement).value })} />
            </Field>
            {v > 0 && (
              <p class="help" id="f-value-ex">
                On a {money(1000, currency)} order this is {money(Math.min(example, 1000), currency)} off.
              </p>
            )}
            {pct && v > 0 && v < 5 && <p class="warn-text">A very small discount is rarely claimed.</p>}
            {pct && v > 50 && <p class="warn-text">That is a deep discount. Check that it fits your margins.</p>}
            <Field id="f-title" label="Title buyers see" error={errors.title} help={`${title.length} of 40 characters`}>
              <input id="f-title" type="text" maxLength={40} value={title} disabled={ended} aria-invalid={errors.title ? 'true' : undefined}
                aria-describedby={desc('f-title', errors, 'title', true)} onInput={(e) => set({ title: (e.target as HTMLInputElement).value, titleTouched: true })} />
            </Field>
          </Card>

          <Card title="Who can use it?" id="who">
            <fieldset class="radios" disabled={ended}>
              <legend class="sr-only">Minimum order</legend>
              <label class="checkline" for="m-none">
                <input type="radio" id="m-none" name="min" checked={!f.hasMin} onChange={() => set({ hasMin: false })} />
                <span>No minimum</span>
              </label>
              <label class="checkline" for="m-some">
                <input type="radio" id="m-some" name="min" checked={f.hasMin} onChange={() => set({ hasMin: true })} />
                <span>Only orders over a minimum amount</span>
              </label>
            </fieldset>
            {f.hasMin && (
              <>
                <Field id="f-min" label={`Minimum order (${currency})`} error={errors.min}>
                  <input id="f-min" type="number" inputMode="decimal" min={0} step="any" value={f.min} disabled={ended}
                    aria-invalid={errors.min ? 'true' : undefined} aria-describedby={desc('f-min', errors, 'min')}
                    onInput={(e) => set({ min: (e.target as HTMLInputElement).value })} />
                </Field>
                <p class="warn-text">Buyers from other stores often spend less than your regulars. A high minimum hides your offer from many of them.</p>
              </>
            )}
          </Card>

          <Card title="How long codes work" id="when">
            <Field id="f-validity" label="Days each buyer gets to use their code">
              <select id="f-validity" value={String(f.validityDays)} disabled={ended} aria-describedby="f-validity-note"
                onChange={(e) => set({ validityDays: Number((e.target as HTMLSelectElement).value) })}>
                {VALIDITY.map((d) => (
                  <option key={d} value={String(d)}>
                    {d} days{d === 21 ? ' (recommended)' : ''}
                  </option>
                ))}
              </select>
            </Field>
            <p class="help" id="f-validity-note">
              Every buyer gets at least {f.validityDays} days to use their code.
            </p>
            <Field id="f-endsAt" label="Stop showing the offer after" error={errors.endsAt}
              help="Codes already given out keep working until their own end date.">
              <input id="f-endsAt" type="date" value={f.endsAt} min={dateIn(2)} max={dateIn(365)} disabled={ended}
                aria-invalid={errors.endsAt ? 'true' : undefined} aria-describedby={desc('f-endsAt', errors, 'endsAt', true)}
                onInput={(e) => set({ endsAt: (e.target as HTMLInputElement).value })} />
            </Field>
          </Card>

          <Card title="Limits" id="limits">
            <Field id="f-maxClaims" label="Total coupons" error={errors.maxClaims} help="When all coupons are claimed, the offer stops showing.">
              <input id="f-maxClaims" type="number" inputMode="numeric" min={1} step={1} value={f.maxClaims} disabled={ended}
                aria-invalid={errors.maxClaims ? 'true' : undefined} aria-describedby={desc('f-maxClaims', errors, 'maxClaims', true)}
                onInput={(e) => set({ maxClaims: (e.target as HTMLInputElement).value })} />
            </Field>
          </Card>

          <Card title="Codes" id="codes">
            <p>We make a unique code for every buyer. Each works only once and only on your store. You don't need to type anything.</p>
            <Field id="f-prefix" label="Code start (optional)" error={errors.prefix}
              help={`Codes will look like ${f.prefix || 'GLOW'}-SP7K3M9QXR.`}>
              <input id="f-prefix" type="text" maxLength={6} value={f.prefix} disabled={ended} autoCapitalize="characters"
                aria-invalid={errors.prefix ? 'true' : undefined} aria-describedby={desc('f-prefix', errors, 'prefix', true)}
                onInput={(e) => set({ prefix: (e.target as HTMLInputElement).value.toUpperCase().replace(/[^A-Z0-9]/g, '') })} />
            </Field>
          </Card>

          {LIFT_TEST_AVAILABLE && <Card title="Measure what your coupon adds" id="lift">
            <label class="checkline" for="f-lift">
              <input id="f-lift" type="checkbox" checked={f.liftTest} disabled={ended} aria-describedby="f-lift-help"
                onChange={(e) => set({ liftTest: (e.target as HTMLInputElement).checked })} />
              <span>Test how many extra orders my coupon brings (recommended)</span>
            </label>
            <p class="help indent" id="f-lift-help">
              For 5 in 100 buyers who see this offer, we show your shop with a link but no coupon. Comparing the two groups shows what the coupon adds. Untick to give every buyer the coupon.
            </p>
          </Card>}
        </div>

        <div class="stack side">
          <Card title="Preview" class="preview-card" id="preview">
            <div class="rewards" aria-label="How buyers see your offer">
              <div class="offer">
                <div class="offer-brand">{brandName}</div>
                <div class="offer-title">{title || 'Your offer'}</div>
                <div class="help">{preview.discountValue > 0 ? dealText(preview) : 'Pick a discount'}</div>
                <div class="help">Use within {f.validityDays}+ days</div>
                <span class="offer-cta" aria-hidden="true">
                  Claim coupon
                </span>
              </div>
            </div>
          </Card>
          <Card title="Discount ideas" id="guidance">
            {!guidance ? (
              <Skel h={40} />
            ) : guidance.rows.length === 0 ? (
              <p class="help">{guidance.genericText}</p>
            ) : (
              <>
                <p class="help">{guidance.label}</p>
                <ul class="plain links mt">
                  {guidance.rows.map((r, i) => (
                    <li key={i}>
                      {r.category ? catLabel(app.categories, r.category) : 'All shops'}: {r.unit === 'percent' ? `${r.typicalMin}% to ${r.typicalMax}%` : `${money(r.typicalMin, 'INR')} to ${money(r.typicalMax, 'INR')}`}
                      <span class="help">
                        <ExtLink href={r.sourceUrl}>{r.sourceName}</ExtLink>, {r.asOf}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Card>
        </div>
      </div>

      {versioned && (
        <Banner tone="info" title="This starts a new version of the offer">
          Changing the discount or the minimum order makes new codes. Codes already given out keep their old terms.
        </Banner>
      )}

      {!ended && (
        <div class="row-wrap form-actions">
          <Button variant="primary" loading={saving} onClick={submit}>
            {offer ? 'Save changes' : 'Publish offer'}
          </Button>
          <Button onClick={() => navigate('/my-offers')} disabled={saving}>
            Cancel
          </Button>
          {offer && offer.status !== 'paused' && (
            <Button loading={busy === 'pause'} onClick={() => act('pause')}>
              Pause offer
            </Button>
          )}
          {offer && offer.status === 'paused' && (
            <Button loading={busy === 'resume'} onClick={() => act('resume')}>
              Resume offer
            </Button>
          )}
          {offer && (
            <Button variant="critical" onClick={() => setConfirmEnd(true)}>
              End offer
            </Button>
          )}
        </div>
      )}
      {confirmEnd && offer && (
        <Card title="End this offer?" id="end-confirm">
          <p>Buyers stop seeing it right away. Codes already claimed keep working until their own end date.</p>
          <div class="row-wrap mt">
            <Button variant="critical" loading={busy === 'end'} onClick={() => act('end')}>
              End offer
            </Button>
            <Button onClick={() => setConfirmEnd(false)}>Keep it</Button>
          </div>
        </Card>
      )}
      {ended && <Banner tone="info" title="This offer has ended">Codes already claimed keep working until their own end date.</Banner>}
    </Page>
  );
}
