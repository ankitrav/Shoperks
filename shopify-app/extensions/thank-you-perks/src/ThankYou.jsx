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
} from "@shopify/ui-extensions-react/checkout";

// Shoperks runtime API (Supabase edge functions)
const API_BASE = "https://uaokecumrzewyrtxzxov.supabase.co/functions/v1";

export default reactExtension("purchase.thank-you.block.render", () => (
  <PerksBanner />
));

function PerksBanner() {
  const api = useApi();
  const settings = useSettings();
  const [pid, setPid] = useState(null);
  const [failed, setFailed] = useState(false);

  const title = settings.banner_title || "🎁 You've unlocked rewards";
  const body =
    settings.banner_body ||
    "Thanks for your order! Claim an exclusive offer from our partner brands.";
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
        // gid://shopify/OrderIdentity/123456 -> 123456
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
        // Review requirement: never surface errors to the buyer — hide the banner instead.
        if (!cancelled) setFailed(true);
      }
    }

    ingest();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Graceful fallback: render nothing if ingestion failed or context is unavailable.
  if (failed || !pid) return null;

  const portalUrl = `${API_BASE}/portal?pid=${encodeURIComponent(pid)}`;

  const onClick = () => {
    // Fire-and-forget click tracking; never block navigation.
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
      <InlineLayout columns={["fill", "auto"]} blockAlignment="center" spacing="base">
        <BlockStack spacing="extraTight">
          <Heading level={2}>{title}</Heading>
          <Text appearance="subdued">{body}</Text>
        </BlockStack>
        <Link to={portalUrl} external onPress={onClick}>
          {cta}
        </Link>
      </InlineLayout>
    </View>
  );
}
