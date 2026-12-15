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
  // Inside the admin, App Bridge can need a moment after page load before it hands out the first token:
  // try up to 3 times (0, 300, 900 ms) rather than sending a request without one (a 401 on the first open).
  for (const wait of [0, 300, 600]) {
    if (wait) await new Promise((r) => setTimeout(r, wait));
    try {
      const t = window.shopify?.idToken ? await window.shopify.idToken() : null;
      if (t || !isEmbedded()) return t;
    } catch {
      if (!isEmbedded()) return null;
    }
  }
  return null;
}

export function bridgeToast(): ShopifyGlobal['toast'] | null {
  return isEmbedded() && window.shopify?.toast ? window.shopify.toast : null;
}
