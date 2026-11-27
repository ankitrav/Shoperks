// Thin wrapper around App Bridge (window.shopify). Everything degrades gracefully when the
// app runs outside the Shopify admin (mock mode, local preview).

interface ShopifyGlobal {
  idToken?: () => Promise<string>;
  toast?: { show: (msg: string, opts?: { duration?: number; action?: string; onAction?: () => void; isError?: boolean }) => void };
}

declare global {
  interface Window {
    shopify?: ShopifyGlobal;
  }
}

export function isEmbedded(): boolean {
  try {
    return !!window.shopify && window.top !== window.self;
  } catch {
    return true; // cross-origin parent access throws: we are inside an iframe
  }
}

/** Session (ID) token for the admin API. App Bridge also attaches it to same-origin fetches automatically. */
export async function idToken(): Promise<string | null> {
  try {
    return window.shopify?.idToken ? await window.shopify.idToken() : null;
  } catch {
    return null;
  }
}

export function bridgeToast(): ShopifyGlobal['toast'] | null {
  return isEmbedded() && window.shopify?.toast ? window.shopify.toast : null;
}
