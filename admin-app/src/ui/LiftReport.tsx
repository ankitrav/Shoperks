// Coupon lift report (SCOPE_U2 7.3, 7.4; WP21), rendered only inside WP11's slot on the offer results page
// (ui/LiftReportSlot.tsx, which owns the #lift-report wrapper). Loads
// GET /advertiser/offers/:id/lift?from&to for the page's date range and renders the server's own wording (api/lib/lift.ts), so the words the
// statistics allow are decided in one place. Hidden when the offer is not in the test (404 not_in_test).
// Shows a number only when the server returns one: below the minimum sample there is no comparison at all.
import { useEffect, useState } from 'preact/hooks';
import { advApi } from '../api/advertiser';
import type { LiftArm, LiftReport as Report } from '../api/advertiser/types';
import { ApiError } from '../api/types';
import { Badge, Card, Skel } from './kit';

const n = (v: number) => v.toLocaleString('en-IN');
const one = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 1 });
const per1000 = (a: LiftArm) => (a.ordersPer1000 === null ? '-' : one(a.ordersPer1000));

function money(v: number, currency: string | null): string {
  try {
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency: currency || 'INR', maximumFractionDigits: 2 }).format(v);
  } catch {
    return `${currency || ''} ${v}`.trim();
  }
}

export function LiftReport(props: { offerId: string; from?: string; to?: string; currency?: string | null }) {
  const [r, setR] = useState<Report | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'hidden' | 'error'>('loading');

  useEffect(() => {
    let live = true;
    setState('loading');
    advApi.lift(props.offerId, props.from && props.to ? { from: props.from, to: props.to } : undefined).then(
      (x) => live && (setR(x), setState('ready')),
      (e) => live && setState(e instanceof ApiError && e.status === 404 ? 'hidden' : 'error'),
    );
    return () => {
      live = false;
    };
  }, [props.offerId, props.from, props.to]);

  if (state === 'hidden') return null;
  return (
    <Card title="What your coupon adds"
      aside={r && <Badge tone={r.status === 'result' ? 'success' : 'info'}>{r.running ? 'Test running' : 'Test stopped'}</Badge>}>
      {state === 'loading' && <Skel h={60} />}
      {state === 'error' && <p class="help">We couldn't load this report. Try again later.</p>}
      {state === 'ready' && r && (
        <>
          <p>
            <strong>{r.headline}</strong>
          </p>
          <p class="help" id="lift-message">{r.message}</p>
          {r.revenueDiff && r.status === 'result' && (
            <p class="help">
              {r.revenueDiff.clear
                ? `Sales per view: ${money(r.revenueDiff.perServe, r.currency ?? props.currency ?? null)} more with the coupon (range ${money(r.revenueDiff.ci[0], r.currency ?? props.currency ?? null)} to ${money(r.revenueDiff.ci[1], r.currency ?? props.currency ?? null)}).`
                : 'Sales per view: no clear difference yet.'}
            </p>
          )}
          <div class="table-wrap">
            <table class="table">
              <caption class="sr-only">Views and orders in each group, {r.from} to {r.to} (UTC)</caption>
              <thead>
                <tr>
                  <th scope="col">Group</th>
                  <th scope="col">Views</th>
                  <th scope="col">Orders</th>
                  <th scope="col">Per 1,000 views</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">With your coupon</th>
                  <td>{n(r.arms.coupon.serves)}</td>
                  <td>{n(r.arms.coupon.orders)}</td>
                  <td>{per1000(r.arms.coupon)}</td>
                </tr>
                <tr>
                  <th scope="row">Link only, no coupon</th>
                  <td>{n(r.arms.link.serves)}</td>
                  <td>{n(r.arms.link.orders)}</td>
                  <td>{per1000(r.arms.link)}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p class="help mt">
            Orders including code-only orders: {n(r.arms.coupon.ordersAny)} with the coupon. These are not used for the result.
          </p>
          <details class="mt">
            <summary>How we measure this</summary>
            <p class="help">
              {Math.round(r.controlShare * 100)} in 100 buyers who see this offer get your shop link without a coupon. Who gets which is decided at random.
              Dates are {r.from} to {r.to} (UTC).
            </p>
            <ul class="plain">
              {r.limits.map((l, i) => (
                <li key={i} class="help">
                  {l}
                </li>
              ))}
            </ul>
          </details>
        </>
      )}
    </Card>
  );
}
