import "@shopify/ui-extensions/preact";
import { render } from "preact";

// Shoperks runtime (Supabase edge functions).
// NOTE: This extension makes NO network calls (no network_access capability needed).
// - Order context travels as URL params on the portal link (no PII).
// - Impressions are logged by the logo image request (/api/px redirects to the logo).
const API_BASE = "https://uaokecumrzewyrtxzxov.supabase.co/functions/v1";
const PORTAL_BASE = "https://www.shoperks.in/rewards.html";
// Dark rounded badge: the plain white logo is invisible on the white Thank You page.
const LOGO_FALLBACK = "https://www.shoperks.in/shoperks-badge.png";

export default async () => {
  render(<PerksBanner />, document.body);
};

// Signals may be missing or not yet populated; read defensively.
export function read(v) {
  if (v && typeof v === "object" && "value" in v) return v.value;
  return v;
}

export function collectContext(api) {
  const shop = api?.shop?.myshopifyDomain ?? "";
  const confirmation = read(api?.orderConfirmation);
  const orderGid = confirmation?.order?.id ?? confirmation?.number ?? "";
  let order = String(orderGid || "").split("/").pop() || "";
  // The checkout editor preview uses a placeholder order (id 0): treat it as unknown
  // so merchant previews don't log fake orders and impressions.
  if (order === "0") order = "";
  const total = read(api?.cost?.totalAmount);
  const amount = total?.amount ? String(Math.round(Number(total.amount))) : "";
  const currency = total?.currencyCode ?? "";
  const codes = (read(api?.discountCodes) ?? []).map((d) => d?.code).filter(Boolean);
  return { shop, order, amount, currency, code: codes[0] ?? "" };
}

export function toQuery(ctx) {
  const qp = new URLSearchParams();
  if (ctx.shop) qp.set("shop", ctx.shop);
  if (ctx.order) qp.set("order", ctx.order);
  if (ctx.amount) qp.set("amount", ctx.amount);
  if (ctx.currency) qp.set("currency", ctx.currency);
  if (ctx.code) qp.set("code", ctx.code);
  return qp.toString();
}

export function buildUrls(ctx) {
  const query = toQuery(ctx);
  return {
    portalUrl: query ? `${PORTAL_BASE}?${query}` : PORTAL_BASE,
    // The logo request doubles as the impression beacon (302 to the real logo).
    // Only fire it once the order id is known, so every impression maps to an order.
    logoUrl: ctx.order ? `${API_BASE}/api/px?${query}` : LOGO_FALLBACK,
  };
}

function PerksBanner() {
  // Reading signal values during render subscribes this component to updates,
  // so the links refresh automatically once order data arrives.
  const settings = read(shopify.settings) ?? {};
  const ctx = collectContext(shopify);
  const { portalUrl, logoUrl } = buildUrls(ctx);

  const title = settings.banner_title || "This is your shopping reward 🎁";
  const body =
    settings.banner_body ||
    "A thank-you for your purchase. Claim one exclusive offer from our partner brands.";
  const cta = settings.cta_label || "View my rewards";

  return (
    <s-box border="base" borderRadius="base" padding="base">
      <s-grid gridTemplateColumns="40px 1fr" alignItems="center" gap="base">
        {/* Fixed-size box: with only max sizes the image collapses to 0 width. */}
        <s-box inlineSize="40px" blockSize="40px">
          <s-image
            src={logoUrl}
            alt="Shoperks"
            inlineSize="fill"
            aspectRatio="1"
            objectFit="contain"
            borderRadius="base"
          />
        </s-box>
        <s-stack direction="block" gap="small-200">
          <s-heading>{title}</s-heading>
          <s-text color="subdued" type="small">
            {body}
          </s-text>
          <s-link href={portalUrl} target="_blank">
            {cta} →
          </s-link>
        </s-stack>
      </s-grid>
    </s-box>
  );
}
