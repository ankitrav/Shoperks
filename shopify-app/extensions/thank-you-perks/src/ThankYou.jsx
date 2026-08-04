import { useEffect, useState } from "react";
import {
  reactExtension,
  useApi,
  useSettings,
  BlockStack,
  InlineLayout,
  Heading,
  Text,
  Link,
  View,
  Image,
} from "@shopify/ui-extensions-react/checkout";

// Shoperks runtime (Supabase edge functions).
// NOTE: This extension makes NO network calls (no network_access capability needed).
// - Order context travels as URL params on the portal link (no PII).
// - Impressions are logged by the logo image request (/api/px redirects to the logo).
const API_BASE = "https://uaokecumrzewyrtxzxov.supabase.co/functions/v1";
const PORTAL_BASE = "https://www.shoperks.in/rewards/";

// Subscribables differ across targets/versions; read defensively.
function read(v) {
  if (v && typeof v === "object" && "current" in v) return v.current;
  return v;
}

export default reactExtension("purchase.thank-you.block.render", () => (
  <PerksBanner />
));

function collectContext(api) {
  const shop = api.shop?.myshopifyDomain ?? "";
  const confirmation = read(api.orderConfirmation);
  const orderGid = confirmation?.order?.id ?? confirmation?.number ?? "";
  const order = String(orderGid || "").split("/").pop() || "";
  const total = read(api.cost?.totalAmount);
  const amount = total?.amount ? String(Math.round(Number(total.amount))) : "";
  const currency = total?.currencyCode ?? "";
  const codes = (read(api.discountCodes) ?? []).map((d) => d?.code).filter(Boolean);
  return { shop, order, amount, currency, code: codes[0] ?? "" };
}

function toQuery(ctx) {
  const qp = new URLSearchParams();
  if (ctx.shop) qp.set("shop", ctx.shop);
  if (ctx.order) qp.set("order", ctx.order);
  if (ctx.amount) qp.set("amount", ctx.amount);
  if (ctx.currency) qp.set("currency", ctx.currency);
  if (ctx.code) qp.set("code", ctx.code);
  return qp.toString();
}

function PerksBanner() {
  const api = useApi();
  const settings = useSettings();
  const [ctx, setCtx] = useState(() => collectContext(api));

  const title = settings.banner_title || "This is your shopping reward 🎁";
  const body =
    settings.banner_body ||
    "A thank-you for your purchase — claim one exclusive offer from our partner brands.";
  const cta = settings.cta_label || "View my rewards";

  // Order data can populate asynchronously after first render — poll briefly.
  useEffect(() => {
    let cancelled = false;
    let attempts = 0;
    const timer = setInterval(() => {
      attempts += 1;
      const next = collectContext(api);
      if (next.order || attempts >= 12) {
        clearInterval(timer);
        if (!cancelled) setCtx(next);
      }
    }, 500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const query = toQuery(ctx);
  const portalUrl = query ? `${PORTAL_BASE}?${query}` : PORTAL_BASE;
  // The logo request doubles as the impression beacon (302 → real logo).
  const logoUrl = query ? `${API_BASE}/api/px?${query}` : "https://www.shoperks.in/logo-final.png";

  return (
    <View border="base" cornerRadius="base" padding="base">
      <InlineLayout columns={[40, "fill"]} blockAlignment="center" spacing="base">
        <View maxInlineSize={40} maxBlockSize={40} cornerRadius="base">
          <Image source={logoUrl} accessibilityDescription="Shoperks" fit="contain" />
        </View>
        <BlockStack spacing="extraTight">
          <Heading level={3}>{title}</Heading>
          <Text appearance="subdued" size="small">
            {body}
          </Text>
          <Link to={portalUrl} external>
            {cta} →
          </Link>
        </BlockStack>
      </InlineLayout>
    </View>
  );
}
