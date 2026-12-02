// SLOT FOR WP21 (coupon lift test report, SCOPE_U2 7.3, 7.4, 10.2). Placed by WP11 on the offer results page
// (screens/OfferResults.tsx), below "After the claim". WP21 replaces the BODY of this component only; the props,
// the export name and the wrapper (id "lift-report", data-slot="lift-report") are the contract.
//
//   props.offer   the offer (Offer from api/advertiser/types); render nothing when offer.liftTest is false
//   props.from    first UTC day of the range the page shows (YYYY-MM-DD)
//   props.to      last UTC day of the range (YYYY-MM-DD)
//   props.currency the advertiser's currency for money values (may be null: fall back to the offer currency)
//
// WP21 is expected to call GET /api/admin/advertiser/offers/:id/lift?from&to (404 when the offer is not in the test)
// and show not_enough_data / no_clear_difference / result in plain words. The page re-renders the slot with new
// from/to when the merchant changes the dates.
import type { Offer } from '../api/advertiser/types';
import { Card } from './kit';

export interface LiftReportSlotProps {
  offer: Offer;
  from: string;
  to: string;
  currency: string | null;
}

export function LiftReportSlot(props: LiftReportSlotProps) {
  if (!props.offer.liftTest) return null;
  return (
    <div id="lift-report" data-slot="lift-report">
      <Card title="Coupon test">
        <p>
          Some buyers see your brand without a coupon, so we can show how many extra orders the coupon brings. Results show here once
          enough buyers have seen your offer.
        </p>
      </Card>
    </div>
  );
}
