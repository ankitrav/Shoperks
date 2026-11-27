// Shopify mandatory compliance webhooks: customers/data_request, customers/redact, shop/redact
// Auth: HMAC-SHA256 signature verification against SHOPIFY_API_SECRET (fail closed).
import { createClient } from "npm:@supabase/supabase-js@2";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

async function hmacBase64(secret: string, body: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, body);
  return btoa(String.fromCharCode(...new Uint8Array(sig)));
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return new Response("method not allowed", { status: 405 });

  const secret = Deno.env.get("SHOPIFY_API_SECRET");
  const hmacHeader = req.headers.get("x-shopify-hmac-sha256") ?? "";
  const topic = req.headers.get("x-shopify-topic") ?? "";
  const shopDomain = (req.headers.get("x-shopify-shop-domain") ?? "").toLowerCase();
  const raw = new Uint8Array(await req.arrayBuffer());

  // Fail closed: without the secret configured we cannot verify, so reject.
  if (!secret) {
    console.error("SHOPIFY_API_SECRET not configured");
    return new Response("unauthorized", { status: 401 });
  }
  const expected = await hmacBase64(secret, raw);
  if (!hmacHeader || !timingSafeEqual(expected, hmacHeader)) {
    return new Response("unauthorized", { status: 401 });
  }

  let payload: Record<string, unknown> = {};
  try { payload = JSON.parse(new TextDecoder().decode(raw)); } catch { /* keep empty */ }

  // Audit trail for every compliance request
  await supabase.from("t_gdpr_request").insert({ topic, shop_domain: shopDomain, payload });

  try {
    if (topic === "customers/redact") {
      const customer = (payload as any).customer ?? {};
      const email = String(customer.email ?? "").toLowerCase().trim();
      if (email && shopDomain) {
        const { data: brand } = await supabase.from("t_partner_brand").select("id")
          .eq("store_type", "shopify").eq("store_identifier", shopDomain).maybeSingle();
        if (brand) {
          await supabase.from("t_partner_order")
            .update({ email: null, phone: null, first_name: "", last_name: "", updated_at: new Date().toISOString() })
            .eq("brand_id", brand.id).eq("email", email);
        }
        // Redact portal lead capture for this contact everywhere
        await supabase.from("t_coupon_allocation")
          .update({ contact_email: null, contact_name: null })
          .eq("contact_email", email);
      }
    } else if (topic === "shop/redact") {
      if (shopDomain) {
        const { data: brand } = await supabase.from("t_partner_brand").select("id")
          .eq("store_type", "shopify").eq("store_identifier", shopDomain).maybeSingle();
        if (brand) {
          await supabase.from("t_partner_order")
            .update({ email: null, phone: null, first_name: "", last_name: "", updated_at: new Date().toISOString() })
            .eq("brand_id", brand.id);
          await supabase.from("t_partner_brand").update({ is_active: false, updated_at: new Date().toISOString() }).eq("id", brand.id);
        }
        await supabase.from("t_shop_install").update({ redacted_at: new Date().toISOString() }).eq("shop_domain", shopDomain);
      }
    }
    // customers/data_request: logged above; support follows up within 30 days per policy.

    await supabase.from("t_gdpr_request").update({ processed_at: new Date().toISOString() })
      .eq("topic", topic).eq("shop_domain", shopDomain).is("processed_at", null);
  } catch (e) {
    console.error("gdpr processing error", { topic, message: (e as Error).message });
    // Still 200: signature was valid and the request is durably logged for manual processing.
  }

  return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
});
