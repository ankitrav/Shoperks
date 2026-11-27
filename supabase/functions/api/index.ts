// Shoperks runtime API v3 — ingest, offers, track, claim, px (impression beacon)
import { createClient } from "npm:@supabase/supabase-js@2";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

// Dark rounded badge: the plain white logo is invisible on the white Thank You page.
const LOGO_URL = "https://www.shoperks.in/shoperks-badge.png";

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

const MAX_BODY = 8_192;
const MAX_PID = 128;
const MAX_STR = 256;
const DOMAIN_RE = /^[a-z0-9][a-z0-9.-]{2,254}\.[a-z]{2,}$/;
const VALID_EVENTS = ["impression", "click", "portal_view", "deal_selected", "coupon_allocated", "redemption"];

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...CORS },
  });
}

async function readBody(req: Request): Promise<Record<string, unknown> | null> {
  const raw = await req.text();
  if (raw.length > MAX_BODY) return null;
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? parsed : null;
  } catch {
    return null;
  }
}

function asId(v: unknown): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n < 1e15 ? n : null;
}

function clip(v: unknown, max = MAX_STR): string {
  return String(v ?? "").slice(0, max);
}

function publicId(storeType: string, orderId: string, storeId: string): string {
  return btoa(`${storeType}:${orderId}:${storeId}`).replaceAll("=", "").replaceAll("+", "-").replaceAll("/", "_");
}

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

interface IngestInput {
  storeType: string;
  shopDomain: string;
  orderIdentifier: string;
  amount: number;
  currency: string;
  couponCode: string | null;
}

function validateIngest(raw: Record<string, unknown>): IngestInput | { error: string } {
  const storeType = clip(raw.storeType || "shopify", 20);
  const shopDomain = clip(raw.shopDomain, 254).toLowerCase().trim();
  const orderIdentifier = clip(raw.orderIdentifier, 64).trim();
  const amount = Math.round(Number(raw.amount ?? 0));
  const currency = clip(raw.currency || "INR", 3).toUpperCase();
  const couponCode = raw.couponCode ? clip(raw.couponCode, 64).trim() : null;

  if (!["shopify", "woo_commerce", "wordpress"].includes(storeType)) return { error: "invalid storeType" };
  if (!DOMAIN_RE.test(shopDomain)) return { error: "invalid shopDomain" };
  if (!orderIdentifier || !/^[\w-]+$/.test(orderIdentifier)) return { error: "invalid orderIdentifier" };
  // Checkout editor previews use a placeholder order id of 0; never record those as orders.
  if (orderIdentifier === "0") return { error: "invalid orderIdentifier" };
  if (!(amount > 0 && amount < 1e12)) return { error: "invalid amount" };
  if (!/^[A-Z]{3}$/.test(currency)) return { error: "invalid currency" };
  return { storeType, shopDomain, orderIdentifier, amount, currency, couponCode };
}

async function performIngest(inp: IngestInput): Promise<string> {
  const pid = publicId(inp.storeType, inp.orderIdentifier, inp.shopDomain);
  await supabase.from("t_order_ingest_log").upsert(
    { public_id: pid, store_type: inp.storeType, order_identifier: inp.orderIdentifier, store_identifier: inp.shopDomain, payload: inp as unknown as Record<string, unknown> },
    { onConflict: "public_id", ignoreDuplicates: true },
  );
  await supabase.from("t_shop_install").upsert({ shop_domain: inp.shopDomain }, { onConflict: "shop_domain", ignoreDuplicates: true });

  const { data: brand } = await supabase.from("t_partner_brand").select("id")
    .eq("store_type", inp.storeType).eq("store_identifier", inp.shopDomain).maybeSingle();

  if (brand) {
    await supabase.from("t_partner_order").upsert(
      { public_id: pid, order_identifier: inp.orderIdentifier, brand_id: brand.id, amount: inp.amount, currency: inp.currency, coupon_code: inp.couponCode },
      { onConflict: "public_id", ignoreDuplicates: true },
    );
    await supabase.from("t_order_ingest_log").update({ status: "processed" }).eq("public_id", pid);
  }
  return pid;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api/, "") || "/";

  try {
    if (path === "/health") return json({ ok: true, service: "shoperks-api", v: 3 });

    // ---- px: impression beacon. Loaded as the banner logo; logs impression, 302s to the logo. ----
    if (path === "/px" && req.method === "GET") {
      try {
        const v = validateIngest({
          storeType: "shopify",
          shopDomain: url.searchParams.get("shop"),
          orderIdentifier: url.searchParams.get("order"),
          amount: url.searchParams.get("amount"),
          currency: url.searchParams.get("currency"),
          couponCode: url.searchParams.get("code"),
        });
        if (!("error" in v)) {
          const pid = await performIngest(v);
          const { data: existing } = await supabase.from("t_event_log").select("id")
            .eq("event_type", "impression").eq("order_public_id", pid).limit(1).maybeSingle();
          if (!existing) {
            const { data: brand } = await supabase.from("t_partner_brand").select("id")
              .eq("store_type", "shopify").eq("store_identifier", v.shopDomain).maybeSingle();
            await supabase.from("t_event_log").insert({ event_type: "impression", brand_id: brand?.id ?? null, order_public_id: pid });
          }
        }
      } catch (_e) { /* beacon must never fail the logo */ }
      return new Response(null, { status: 302, headers: { Location: LOGO_URL, "Cache-Control": "no-store", ...CORS } });
    }

    if (path === "/ingest" && req.method === "POST") {
      const body = await readBody(req);
      if (!body) return json({ error: "invalid body" }, 400);
      const v = validateIngest(body);
      if ("error" in v) return json({ error: v.error }, 400);
      const pid = await performIngest(v);
      return json({ pid }, 201);
    }

    if (path === "/offers" && req.method === "GET") {
      const pid = clip(url.searchParams.get("pid"), MAX_PID);
      const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 6, 1), 12);

      let excludeBrandId: number | null = null;
      let orderAmount: number | null = null;
      let orderCategory: string | null = null;
      if (pid) {
        const { data: order } = await supabase.from("t_partner_order")
          .select("brand_id, amount, t_partner_brand(category)").eq("public_id", pid).maybeSingle();
        if (order) {
          excludeBrandId = order.brand_id;
          orderAmount = order.amount;
          orderCategory = (order as any).t_partner_brand?.category ?? null;
        }
      }

      let q = supabase.from("t_partner_deal")
        .select("id, title, description, image, category, min_order_amount, valid_till, allocated_count, max_allocations, brand_id, t_partner_brand!inner(id, name, tagline, logo, website, is_active, category)")
        .eq("is_active", true)
        .eq("t_partner_brand.is_active", true)
        .gt("end_time", new Date().toISOString())
        .gt("valid_till", new Date().toISOString());
      if (excludeBrandId) q = q.neq("brand_id", excludeBrandId);
      const { data: deals, error } = await q.limit(50);
      if (error) throw error;

      const scored = (deals ?? [])
        .filter((d: any) => d.allocated_count < d.max_allocations)
        .filter((d: any) => orderAmount === null || Number(d.min_order_amount) <= orderAmount)
        .filter((d: any) => /^https:\/\//.test(d.t_partner_brand.website))
        .map((d: any) => ({
          dealId: d.id,
          title: d.title,
          description: d.description,
          image: d.image,
          category: d.category,
          validTill: d.valid_till,
          brand: { id: d.t_partner_brand.id, name: d.t_partner_brand.name, tagline: d.t_partner_brand.tagline, logo: d.t_partner_brand.logo, website: d.t_partner_brand.website },
          _score: (orderCategory && d.category === orderCategory ? 100 : 0) + Math.min(Number(d.allocated_count), 50),
        }))
        .sort((a: any, b: any) => b._score - a._score)
        .slice(0, limit)
        .map(({ _score, ...rest }: any) => rest);

      return json({ offers: scored, pid });
    }

    if (path === "/track" && req.method === "POST") {
      const body = await readBody(req);
      if (!body) return json({ error: "invalid body" }, 400);
      const event = clip(body.event, 32);
      if (!VALID_EVENTS.includes(event)) return json({ error: "invalid event" }, 400);
      const pid = body.pid ? clip(body.pid, MAX_PID) : null;
      const metadata = typeof body.metadata === "object" && body.metadata !== null
        ? JSON.parse(JSON.stringify(body.metadata).slice(0, 2048) || "{}")
        : {};
      await supabase.from("t_event_log").insert({
        event_type: event,
        brand_id: asId(body.brandId),
        deal_id: asId(body.dealId),
        order_public_id: pid,
        metadata,
      });
      if (event === "click" && pid) {
        await supabase.from("t_partner_order").update({ is_clicked: true, updated_at: new Date().toISOString() }).eq("public_id", pid);
      }
      return json({ ok: true }, 201);
    }

    if (path === "/claim" && req.method === "POST") {
      const body = await readBody(req);
      if (!body) return json({ error: "invalid body" }, 400);
      const dealId = asId(body.dealId);
      const email = clip(body.email, 254).trim().toLowerCase();
      const name = clip(body.name, 100).trim();
      const pid = body.pid ? clip(body.pid, MAX_PID) : "";
      if (!dealId) return json({ error: "dealId is required" }, 400);
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: "valid email is required" }, 400);
      if (body.consent !== true) return json({ error: "consent is required" }, 400);

      const contactHash = await sha256Hex(email);
      const { data, error } = await supabase.rpc("fn_allocate_coupon", {
        p_deal_id: dealId, p_pid: pid, p_contact_hash: contactHash, p_email: email, p_name: name,
      });
      if (error) throw error;
      const row = Array.isArray(data) ? data[0] : data;
      if (!row || row.status === "not_found") return json({ error: "deal not found" }, 404);
      if (row.status !== "ok") return json({ error: row.status }, 409);
      return json({ code: row.code, title: row.deal_title, brand: { name: row.brand_name, website: row.brand_website }, validTill: row.valid_till });
    }

    return json({ error: "not found" }, 404);
  } catch (e) {
    console.error("api error", { path, message: (e as Error).message });
    return json({ error: "internal error" }, 500);
  }
});
