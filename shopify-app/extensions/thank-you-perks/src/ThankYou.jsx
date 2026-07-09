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
const DEBUG = true; // set false before final deploy

function dlog(...args) {
  if (DEBUG) console.log("[Shoperks]", ...args);
}

// Subscribable values differ across targets/versions: sometimes {current},
// sometimes plain. Read defensively.
function read(v) {
  if (v && typeof v === "object" && "current" in v) return v.current;
  return v;
}

export default reactExtension("purchase.thank-you.block.render", () => (
  <PerksBanner />
));

function PerksBanner() {
  const api = useApi();
  const settings = useSettings();
  const [pid, setPid] = useState(null);
  const [failed, setFailed] = useState(false);

  const title = settings.banner_title || "This is your shopping reward 🎁";
  const body =
    settings.banner_body ||
    "A thank-you for your purchase — claim one exclusive offer from our partner brands.";
  const cta = settings.cta_label || "View my rewards";

  useEffect(() => {
    let cancelled = false;

    function collectContext() {
      const shopDomain = api.shop?.myshopifyDomain ?? "";

      const confirmation = read(api.orderConfirmation);
      const orderGid = confirmation?.order?.id ?? confirmation?.number ?? "";
      const orderIdentifier = String(orderGid || "").split("/").pop() || "";

      const total = read(api.cost?.totalAmount);
      const amount = total?.amount ? Number(total.amount) : 0;
      const currency = total?.currencyCode ?? "";

      const codes = (read(api.discountCodes) ?? []).map((d) => d?.code).filter(Boolean);

      return { shopDomain, orderIdentifier, amount, currency, couponCode: codes[0] ?? null };
    }

    async function send(ctx) {
      const res = await fetch(`${API_BASE}/api/ingest`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storeType: "shopify",
          shopDomain: ctx.shopDomain,
          orderIdentifier: ctx.orderIdentifier,
          amount: ctx.amount > 0 ? ctx.amount : 1, // order context can lack totals on some targets
          currency: /^[A-Z]{3}$/.test(ctx.currency) ? ctx.currency : "INR",
          couponCode: ctx.couponCode,
        }),
      });
      dlog("ingest status", res.status);
      if (!res.ok) throw new Error(`ingest failed: ${res.status}`);
      return res.json();
    }

    async function run() {
      try {
        // Order data can populate asynchronously after first render — poll up to ~6s.
        let ctx = collectContext();
        for (let attempt = 0; attempt < 12 && !ctx.orderIdentifier && !cancelled; attempt++) {
          dlog("waiting for order context, attempt", attempt + 1, ctx);
          await new Promise((r) => setTimeout(r, 500));
          ctx = collectContext();
        }
        dlog("final context", ctx);
        if (cancelled) return;
        if (!ctx.shopDomain || !ctx.orderIdentifier) throw new Error("order context unavailable");

        const data = await send(ctx);
        dlog("ingest ok, pid", data.pid);
        if (!cancelled) setPid(data.pid);
      } catch (e) {
        dlog("error:", e?.message ?? e);
        if (!cancelled) setFailed(true);
      }
    }

    run();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // In the checkout editor there is no real order: always render for customization.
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
