// Shop domain validation. Shopify shop domains are <handle>.myshopify.com.

const SHOP_RE = /^[a-z0-9][a-z0-9-]{0,98}\.myshopify\.com$/;

export function normalizeShopDomain(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().toLowerCase();
  return SHOP_RE.test(s) ? s : null;
}

export function shopHandle(domain: string): string {
  return domain.replace(/\.myshopify\.com$/, "");
}
