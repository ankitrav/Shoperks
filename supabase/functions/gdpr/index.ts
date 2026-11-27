// Edge function `gdpr`: Shopify mandatory compliance webhooks (HMAC, fail closed).
// Logic lives in handler.ts (unit tested). Requires migration 008 (fn_gdpr_log, fn_customer_redact,
// fn_shop_redact); the v1 version of this function keeps working until 008 is applied.
import { createClient } from "npm:@supabase/supabase-js@2";
import { BackendDb, supabaseRpc } from "../_shared/db.ts";
import { handleGdpr } from "./handler.ts";

const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const db = new BackendDb(supabaseRpc(supabase));

Deno.serve((req: Request) => handleGdpr(req, { db, secret: Deno.env.get("SHOPIFY_API_SECRET") }));
