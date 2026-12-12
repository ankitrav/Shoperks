// Launch switches for features that are built but not live yet. Flip one only in its ROLLOUT_U2 section 11 step,
// together with the matching server flag, then rebuild the SPA (node build.mjs) and redeploy it.
//
// LIFT_TEST_AVAILABLE: the coupon lift test (server flag lift_test, ROLLOUT_U2 11.3). While false the offer form
// hides the lift card and every offer is saved with liftTest false, so no brand is told about a test that is not
// running (Advertiser Terms 5).
export const LIFT_TEST_AVAILABLE = false;
