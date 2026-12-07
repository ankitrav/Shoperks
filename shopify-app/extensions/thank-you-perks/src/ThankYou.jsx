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
// - Environments (docs/v2/STAGING.md 4.1): the SAME bundle runs on staging and production. Endpoints come
//   from the fixed ENDPOINTS table, picked by the `env` key of the same metafield (only our app can write
//   it): no `env` key = prod, "staging" = staging, anything else = nothing rendered anywhere (fail closed).
//   No metafield yet: buyers see nothing; the editor shows the preview with the plain icon and sends NO
//   ping, so a fresh staging store never calls the production API.
export const ENDPOINTS = {
  prod: {
    api: "https://uaokecumrzewyrtxzxov.supabase.co/functions/v1",
    portal: "https://www.shoperks.in/rewards.html",
    icon: "https://www.shoperks.in/gift-icon.png",
  },
  // STAGING_SUPABASE_REF is filled in by scripts/staging-fill.sh from .env.staging (docs/v2/STAGING.md 2).
  // Until then this entry is invalid and a staging metafield renders nothing.
  staging: {
    api: "https://xkzvpkompvtdgudtxmls.supabase.co/functions/v1",
    portal: "https://shoperks-staging.vercel.app/rewards.html",
    icon: "https://shoperks-staging.vercel.app/gift-icon.png",
  },
};
// Neutral gift icon: no Shoperks branding inside checkout (App Store req 5.6.3).
export const ICON_URL = ENDPOINTS.prod.icon;
export const CONFIG_NAMESPACE = "$app:shoperks";
export const CONFIG_KEY = "config";

const SUPABASE_API_RE = /^https:\/\/[a-z]{20}\.supabase\.co\/functions\/v1$/;
const HTTPS_FILE_RE = /^https:\/\/[a-z0-9.-]+\.[a-z]{2,}\/[\w./-]+$/;

/** An entry is usable only when every URL is complete (no unfilled placeholder). */
export function endpointsValid(e) {
  return Boolean(e && SUPABASE_API_RE.test(e.api) && HTTPS_FILE_RE.test(e.portal) && HTTPS_FILE_RE.test(e.icon));
}

/** Endpoints for a metafield `env` value: undefined (no key) = prod, "staging" = staging, else null. */
export function endpointsFor(env, table = ENDPOINTS) {
  let key;
  if (env === undefined) key = "prod";
  else if (env === "staging") key = "staging";
  else return null;
  const e = Object.prototype.hasOwnProperty.call(table, key) ? table[key] : null;
  return endpointsValid(e) ? e : null;
}

export default async () => {
  render(<PerksBanner />, document.body);
};

// Signals may be missing or not yet populated; read defensively.
export function read(v) {
  if (v && typeof v === "object" && "value" in v) return v.value;
  return v;
}

/**
 * Reads the $app:shoperks/config shop metafield.
 *   "on":      {"enabled": true}, with no `env` key or a known one
 *   "off":     a readable object with a known env and without enabled === true
 *   "missing": no metafield, not loaded yet, or unreadable (not a JSON object)
 *   "invalid": an `env` this bundle does not know, or whose entry is not filled in (fail closed)
 * `endpoints` is set for "on" and "off" only.
 */
export function readConfig(api, table = ENDPOINTS) {
  const none = { state: "missing", env: null, endpoints: null };
  const entries = read(api?.appMetafields);
  if (!Array.isArray(entries)) return none;
  const entry = entries.find((e) => {
    const m = e?.metafield;
    if (!m || m.key !== CONFIG_KEY) return false;
    if (e?.target?.type && String(e.target.type).toLowerCase() !== "shop") return false;
    return !m.namespace || m.namespace === CONFIG_NAMESPACE || m.namespace === "$app";
  });
  const raw = entry?.metafield?.value;
  if (raw === undefined || raw === null || raw === "") return none;
  let parsed;
  try {
    parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch (_e) {
    return none; // unreadable config: hidden for buyers, no ping in the editor
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return none;
  const hasEnv = Object.prototype.hasOwnProperty.call(parsed, "env");
  const env = hasEnv ? parsed.env : undefined;
  const endpoints = endpointsFor(env, table);
  if (!endpoints) return { state: "invalid", env: hasEnv ? env : "prod", endpoints: null };
  return { state: parsed.enabled === true ? "on" : "off", env: hasEnv ? env : "prod", endpoints };
}

/** "on" | "off" | "missing" | "invalid" (see readConfig). */
export function configState(api) {
  return readConfig(api).state;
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
export function pxUrl(ctx, apiBase = ENDPOINTS.prod.api) {
  if (!ctx.shop) return null;
  const qp = new URLSearchParams({ shop: ctx.shop });
  if (ctx.preview) {
    qp.set("preview", "1");
    return `${apiBase}/api/px?${qp}`;
  }
  if (!ctx.order) return null; // real page, order not known yet: plain icon until it is
  qp.set("order", ctx.order);
  return `${apiBase}/api/px?${qp}`;
}

/**
 * Banner URLs for an endpoints entry. `null` (no metafield yet, editor only): plain icon, no ping, and a
 * portal link without order context, so nothing is sent to any API.
 */
export function buildUrls(ctx, endpoints = ENDPOINTS.prod) {
  if (!endpoints) return { portalUrl: ENDPOINTS.prod.portal, logoUrl: ICON_URL };
  const query = toQuery(ctx);
  return {
    portalUrl: query ? `${endpoints.portal}?${query}` : endpoints.portal,
    // The icon request doubles as the impression beacon / editor preview ping (302 to the icon).
    logoUrl: pxUrl(ctx, endpoints.api) ?? endpoints.icon,
  };
}

/** The store's display name (falls back to empty, never the myshopify domain). */
export function shopName(api) {
  const n = read(api?.shop?.name);
  return typeof n === "string" ? n.trim().slice(0, 60) : "";
}

/**
 * Banner copy. Merchant settings win; the defaults speak only as the host store ("a thank-you gift from
 * <store>") and never mention partner brands (App Store 5.6.3 fallback).
 */
export function bannerCopy(settings = {}, store = "") {
  return {
    title: settings.banner_title || (store ? `A thank-you gift from ${store} 🎁` : "A thank-you gift for you 🎁"),
    body: settings.banner_body || "Thanks for your order. Your gift is ready to claim.",
    cta: settings.cta_label || "Claim my gift",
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
  const config = readConfig(shopify);
  // Unknown env (or an unfilled staging entry): nothing, for buyers and in the editor.
  if (config.state === "invalid") return null;
  const live = config.state === "on";
  const ctx = collectContext(shopify);
  // Buyers: nothing unless explicitly live. Checkout editor: always, marked as a preview, so the
  // merchant can place the block (and the icon request sends the preview ping once a config exists).
  if (!live && !ctx.preview) return null;
  const settings = read(shopify.settings) ?? {};
  const { portalUrl, logoUrl } = buildUrls(ctx, config.endpoints);

  // App Store 5.6.3 fallback (docs/v2/compliance/SHOPIFY_SUPPORT_2026-12-07.md section 5): the default
  // copy is the host store's own thank-you gift. No partner brand names, logos or offer details appear
  // in checkout; partner coupons are shown only on the rewards page after the buyer clicks.
  const { title, body, cta } = bannerCopy(settings, shopName(shopify));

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
