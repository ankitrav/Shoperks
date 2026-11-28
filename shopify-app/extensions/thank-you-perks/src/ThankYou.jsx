import "@shopify/ui-extensions/preact";
import { render } from "preact";

// Shoperks runtime (Supabase edge functions).
// NOTE: This extension makes NO network calls (no network_access capability needed).
// - Order context travels as URL params on the portal link (no PII).
// - Impressions are logged by the icon image request (/api/px redirects to the gift icon).
// - In the checkout editor the icon request is a preview ping (/api/px?preview=1) so the
//   merchant's onboarding can see the block was placed. It logs no order or impression.
// - Strictly opt-in: the banner shows only when the app-owned shop metafield $app:shoperks/config
//   says {"enabled": true}. The Shoperks admin writes true only while the shop is live (category saved
//   and offers on) and false otherwise. No metafield (every v1 install until setup is done) or an
//   unreadable one means hidden: buyers never see a banner that leads to an empty portal.
// - In the checkout editor the banner always renders, marked as a preview, so merchants can see and
//   place the block before setup is finished.
const API_BASE = "https://uaokecumrzewyrtxzxov.supabase.co/functions/v1";
const PORTAL_BASE = "https://www.shoperks.in/rewards.html";
// Neutral gift icon: no Shoperks branding inside checkout (App Store req 5.6.3).
export const ICON_URL = "https://www.shoperks.in/gift-icon.png";
export const CONFIG_NAMESPACE = "$app:shoperks";
export const CONFIG_KEY = "config";

export default async () => {
  render(<PerksBanner />, document.body);
};

// Signals may be missing or not yet populated; read defensively.
export function read(v) {
  if (v && typeof v === "object" && "value" in v) return v.value;
  return v;
}

/**
 * "on" only for an explicit {"enabled": true} in the $app:shoperks/config shop metafield.
 * "off" for {"enabled": false}, anything unreadable, or no metafield at all (fail closed).
 */
export function configState(api) {
  const entries = read(api?.appMetafields);
  if (!Array.isArray(entries)) return "missing";
  const entry = entries.find((e) => {
    const m = e?.metafield;
    if (!m || m.key !== CONFIG_KEY) return false;
    if (e?.target?.type && String(e.target.type).toLowerCase() !== "shop") return false;
    return !m.namespace || m.namespace === CONFIG_NAMESPACE || m.namespace === "$app";
  });
  const raw = entry?.metafield?.value;
  if (raw === undefined || raw === null || raw === "") return "missing";
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (parsed && typeof parsed === "object" && parsed.enabled === true) return "on";
  } catch (_e) {
    // Unreadable config: fail closed (hidden).
  }
  return "off";
}

/** True only when the Shoperks admin has switched the banner on for this live shop. */
export function isEnabled(api) {
  return configState(api) === "on";
}

/** Rendered inside the checkout editor (merchant preview), not a real Thank You page. */
export function isEditor(api) {
  return Boolean(read(api?.extension)?.editor ?? api?.extension?.editor);
}

export function collectContext(api) {
  const shop = api?.shop?.myshopifyDomain ?? "";
  const confirmation = read(api?.orderConfirmation);
  const orderGid = confirmation?.order?.id ?? confirmation?.number ?? "";
  let order = String(orderGid || "").split("/").pop() || "";
  // The checkout editor preview uses a placeholder order (id 0): treat it as a preview,
  // never as a real order (no fake orders or impressions).
  const placeholder = order === "0";
  if (placeholder) order = "";
  const total = read(api?.cost?.totalAmount);
  const amount = total?.amount ? String(Math.round(Number(total.amount))) : "";
  const currency = total?.currencyCode ?? "";
  return { shop, order, amount, currency, preview: placeholder || isEditor(api) };
}

/** Portal link: store domain, order number, order total and currency only (What we share page). */
export function toQuery(ctx) {
  const qp = new URLSearchParams();
  if (ctx.shop) qp.set("shop", ctx.shop);
  if (ctx.order) qp.set("order", ctx.order);
  if (ctx.amount) qp.set("amount", ctx.amount);
  if (ctx.currency) qp.set("currency", ctx.currency);
  return qp.toString();
}

/** Beacon: shop and order only (SCOPE 6.2: px no longer sends amount, currency or code). */
export function pxUrl(ctx) {
  if (!ctx.shop) return null;
  const qp = new URLSearchParams({ shop: ctx.shop });
  if (ctx.preview) {
    qp.set("preview", "1");
    return `${API_BASE}/api/px?${qp}`;
  }
  if (!ctx.order) return null; // real page, order not known yet: plain icon until it is
  qp.set("order", ctx.order);
  return `${API_BASE}/api/px?${qp}`;
}

export function buildUrls(ctx) {
  const query = toQuery(ctx);
  return {
    portalUrl: query ? `${PORTAL_BASE}?${query}` : PORTAL_BASE,
    // The icon request doubles as the impression beacon / editor preview ping (302 to the icon).
    logoUrl: pxUrl(ctx) ?? ICON_URL,
  };
}

/** Preview note shown in the checkout editor only (never to buyers). */
export function previewNote(live) {
  return live
    ? "Preview. Buyers see this banner on the Thank You page."
    : "Preview only. Buyers do not see this banner until you finish setup in the Shoperks app and offers are on.";
}

function PerksBanner() {
  // Reading signal values during render subscribes this component to updates,
  // so the banner refreshes once order data or the metafield arrives.
  const live = isEnabled(shopify);
  const ctx = collectContext(shopify);
  // Buyers: nothing unless explicitly live. Checkout editor: always, marked as a preview, so the
  // merchant can place the block (and the icon request still sends the preview ping).
  if (!live && !ctx.preview) return null;
  const settings = read(shopify.settings) ?? {};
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
            alt=""
            inlineSize="fill"
            aspectRatio="1"
            objectFit="contain"
            borderRadius="base"
          />
        </s-box>
        <s-stack direction="block" gap="small-200">
          {ctx.preview ? (
            <s-text type="small" color="subdued">
              {previewNote(live)}
            </s-text>
          ) : null}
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
