import type { BannerHealth, Bootstrap } from '../api/types';

/** Banner health: server value if provided, else derived from the preview ping and 30-day impressions. */
export function bannerHealth(b: Bootstrap): BannerHealth {
  if (b.health) return b.health;
  if (b.summary30d.impressions > 0) return 'live';
  return b.onboarding.blockSeen ? 'waiting' : 'not_added';
}

export const HEALTH_TEXT: Record<BannerHealth, string> = {
  live: 'Banner is live on your Thank You page',
  waiting: 'Banner added. Waiting for your first order.',
  missing: "We haven't seen your banner for 24 hours, but you had orders. It may have been removed.",
  not_added: "The banner isn't on your Thank You page yet.",
};
