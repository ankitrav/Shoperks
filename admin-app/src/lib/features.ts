// Launch switches for features that are built but not live yet. Flip one only in its ROLLOUT_U2 section 11 step,
// together with the matching server flag, then rebuild the SPA (node build.mjs) and redeploy it.
//
// LIFT_TEST_AVAILABLE: the coupon lift test (server flag lift_test, ROLLOUT_U2 11.3). While false the offer form
// hides the lift card and every offer is saved with liftTest false, so no brand is told about a test that is not
// running (Advertiser Terms 5).
export const LIFT_TEST_AVAILABLE = false;

// REMINDERS_AVAILABLE: buyer reminder emails (server flag expiry_reminders, ROLLOUT_U2 section 11 reminders step,
// together with REMINDERS_ON in portal-site/rewards.html). While false the reminder numbers are hidden.
export const REMINDERS_AVAILABLE = false;

// AUTO_APPLY_AVAILABLE: links that apply the code on the brand's store (server flag auto_apply_links,
// ROLLOUT_U2 11.1 step 4). While false the "code applied" share is hidden (every link is copy mode).
export const AUTO_APPLY_AVAILABLE = false;
