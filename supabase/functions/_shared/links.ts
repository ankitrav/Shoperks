// Shop links for claimed coupons (SCOPE_U2 5.1). Pure functions: Deno (api, jobs) and Node 22 (tests).
//
// Auto-apply link (Online Store route, Shopify Help Center "Managing discount codes"):
//   https://{store}/discount/{CODE}?redirect={path}
// "Your shareable link or QR code can have only a single discount applied to it", "work only for active
// discounts", the discount "stays applied until it's removed". Headless storefronts (Hydrogen) do not get this
// route for free: handleShopifyRoutes does not list /discount/{code}, so jobs/discount_link_probe decides per
// store whether to use it ('auto') or the plain website link plus copy code ('copy').
//   https://help.shopify.com/en/manual/discounts/managing-discount-codes
//   https://shopify.dev/docs/api/hydrogen/latest/request-handling/handle-shopify-routes
// The serve token (sp, 16 hex) rides in the redirect path, so the advertiser's landing_site carries it.

export type LinkMode = "auto" | "copy";

export const SP_RE = /^[0-9a-f]{16}$/;
export const HOST_RE = /^[a-z0-9][a-z0-9.-]{1,252}\.[a-z]{2,}$/;
const MAX_CODE = 64;

/** https URL with sp=<token> added (existing query kept, an existing sp replaced). null if not https. */
export function withSp(url: string | null | undefined, token: string | null | undefined): string | null {
  if (!url) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password) return null;
  if (token && SP_RE.test(token)) u.searchParams.set("sp", token);
  return u.toString();
}

/** https://{host}/discount/{CODE}?redirect=%2F%3Fsp%3D{token} (or redirect=%2F without a token). */
export function discountLink(host: string | null | undefined, code: string | null | undefined,
                             token?: string | null): string | null {
  const h = String(host ?? "").trim().toLowerCase();
  const c = String(code ?? "").trim();
  if (!HOST_RE.test(h) || !c || c.length > MAX_CODE) return null;
  const path = token && SP_RE.test(token) ? `/?sp=${token}` : "/";
  return `https://${h}/discount/${encodeURIComponent(c)}?redirect=${encodeURIComponent(path)}`;
}

export interface ShopLinkInput {
  mode: string | null | undefined;     // fn_brand_link link_mode
  host: string | null | undefined;     // discount link host (advertiser primary domain)
  code: string | null | undefined;     // the buyer's code (only when it is theirs to see)
  website: string | null | undefined;  // brand website (plain link)
  token: string | null | undefined;    // serve token of this claim
}

/**
 * The link behind "Shop now". 'auto' only when the probe passed AND the code is known (an auto link contains
 * the code, so it is never built for a caller who may not see the code). Anything else falls back to the plain
 * website with sp. null when there is no safe https link at all.
 */
export function shopLink(i: ShopLinkInput): { url: string; mode: LinkMode } | null {
  if (i.mode === "auto" && i.code) {
    const url = discountLink(i.host, i.code, i.token);
    if (url) return { url, mode: "auto" };
  }
  const url = withSp(i.website, i.token);
  return url ? { url, mode: "copy" } : null;
}

/** Reads sp from a landing URL, also inside an encoded redirect (/discount/C?redirect=%2F%3Fsp%3D...). */
export function extractSp(landing: string | null | undefined): string | null {
  if (!landing) return null;
  try {
    const u = new URL(landing, "https://x/");
    const direct = u.searchParams.get("sp");
    if (direct && SP_RE.test(direct)) return direct;
    const redirect = u.searchParams.get("redirect");
    if (redirect) {
      const inner = new URL(redirect, "https://x/").searchParams.get("sp");
      if (inner && SP_RE.test(inner)) return inner;
    }
  } catch { /* not a URL */ }
  return null;
}
