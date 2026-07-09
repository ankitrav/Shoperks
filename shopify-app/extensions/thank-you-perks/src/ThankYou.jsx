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

// Shoperks runtime API (Supabase edge functions)
const API_BASE = "https://uaokecumrzewyrtxzxov.supabase.co/functions/v1";
const LOGO_URL = "https://www.shoperks.in/logo-final.png";

export default reactExtension("purchase.thank-you.block.render", () => (
  <PerksBanner />
));

function PerksBanner() {
  const api = useApi();
  const settings = useSettings();
  const [pid, setPid] = useState(null);
  const [failed, setFailed] = useState(false);

  // Merchant-customizable via the checkout editor; Shoperks name intentionally absent.
  const title = settings.banner_title || "This is your shopping reward 🎁";
  const body =
    settings.banner_body ||
    "A thank-you for your purchase — claim one exclusive offer from our partner brands.";
  const cta = settings.cta_label || "View my rewards";

  useEffect(() => {
    let cancelled = false;

    async function ingest() {
      try {
        const shopDomain = api.shop?.myshopifyDomain ?? "";
        const orderGid =
          api.orderConfirmation?.current?.order?.id ??
          api.orderConfirmation?.current?.number ??
          "";
        const orderIdentifier = String(orderGid).split("/").pop() || "";
        const total = api.cost?.totalAmount?.current;
        const amount = total?.amount ? Number(total.amount) : 0;
        const currency = total?.currencyCode ?? "INR";
        const discountCodes = (api.discountCodes?.current ?? [])
          .map((d) => d.code)
          .filter(Boolean);

        if (!shopDomain || !orderIdentifier || !(amount > 0)) {
          throw new Error("missing order context");
        }

        const res = await fetch(`${API_BASE}/api/ingest`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            storeType: "shopify",
            shopDomain,
            orderIdentifier,
            amount,
            currency,
            couponCode: discountCodes[0] ?? null,
          }),
        });
        if (!res.ok) throw new Error(`ingest failed: ${res.status}`);
        const data = await res.json();
        if (!cancelled) setPid(data.pid);
      } catch (_e) {
        // Never surface errors to the buyer — hide the banner instead.
        if (!cancelled) setFailed(true);
      }
    }

    ingest();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // In the checkout editor there is no real order: always render so merchants
  // can see and customize the banner. On real orders, hide silently on failure.
  const inEditor = Boolean(api.extension?.editor);
  if (!inEditor && (failed || !pid)) return null;

  const portalUrl = pid
    ? `${API_BASE}/portal?pid=${encodeURIComponent(pid)}`
    : `${API_BASE}/portal`;

  const onClick = () => {
    try {
      fetch(`${API_BASE}/api/track`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event: "click", pid }),
      });
    } catch (_e) {
      /* noop */
    }
  };

  return (
    <View border="base" cornerRadius="base" padding="base">
      <InlineLayout columns={[40, "fill"]} blockAlignment="center" spacing="base">
        <View maxInlineSize={40} maxBlockSize={40} cornerRadius="base">
          <Image source={LOGO_URL} accessibilityDescription="Shoperks" fit="contain" />
        </View>
        <BlockStack spacing="extraTight">
          <Heading level={3}>{title}</Heading>
          <Text appearance="subdued" size="small">
            {body}
          </Text>
          <Link to={portalUrl} external onPress={onClick}>
            {cta} →
          </Link>
        </BlockStack>
      </InlineLayout>
    </View>
  );
}
