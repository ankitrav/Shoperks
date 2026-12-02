// Optional access scope request (SCOPE 6.1, U2-5): "Publish offers" needs write_discounts so Shoperks can create
// the single-use codes on the advertiser's store. App Bridge shows Shopify's own approval prompt. Outside the admin
// (mock mode) the request is treated as approved so every screen can be reached.
declare const __MOCK__: boolean;

export const DISCOUNT_SCOPE = 'write_discounts';

interface ScopesApi {
  request: (scopes: string[]) => Promise<{ result?: string; detail?: { granted?: string[] } }>;
}

export async function requestDiscountScope(): Promise<'granted' | 'declined' | 'unavailable'> {
  const s = (window as unknown as { shopify?: { scopes?: ScopesApi } }).shopify?.scopes;
  if (!s?.request) return __MOCK__ ? 'granted' : 'unavailable';
  try {
    const r = await s.request([DISCOUNT_SCOPE]);
    return r?.result === 'granted-all' || r?.detail?.granted?.includes(DISCOUNT_SCOPE) ? 'granted' : 'declined';
  } catch {
    return 'declined';
  }
}
