export const fmtNum = (n: number) => new Intl.NumberFormat('en-IN').format(Math.round(n));

export function pct(num: number, den: number): number | null {
  return den > 0 ? (num / den) * 100 : null;
}

export function fmtPct(v: number | null): string {
  return v === null ? '-' : `${v.toFixed(1)}%`;
}

/** "Up 12%" / "Down 4%" / "No change", or null when there is no previous data. */
export function change(cur: number, prev: number | undefined | null): { dir: 'up' | 'down' | 'flat'; text: string } | null {
  if (prev === undefined || prev === null || prev === 0) return null;
  const d = ((cur - prev) / prev) * 100;
  if (Math.abs(d) < 0.5) return { dir: 'flat', text: 'No change vs previous period' };
  return { dir: d > 0 ? 'up' : 'down', text: `${d > 0 ? 'Up' : 'Down'} ${Math.abs(Math.round(d))}% vs previous period` };
}

/** Store handle from the myshopify domain, for admin.shopify.com deep links. */
export const storeHandle = (domain: string) => domain.replace(/\.myshopify\.com$/, '');

/** Checkout editor on the Thank You page with the apps panel (SCOPE 9; exact params verified in WP0). */
export const editorUrl = (domain: string) =>
  `https://admin.shopify.com/store/${storeHandle(domain)}/settings/checkout/editor?page=thank-you&context=apps`;

export const SUPPORT_EMAIL = 'shoperks.tech@gmail.com';
export const PRIVACY_URL = 'https://www.shoperks.in/rewards-privacy.html';
