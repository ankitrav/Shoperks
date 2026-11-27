// Edge function `webhooks`: Shopify app webhooks (HMAC). Deploy with --no-verify-jwt.
import { createClient } from "npm:@supabase/supabase-js@2";
import { BackendDb, supabaseRpc } from "../_shared/db.ts";
import { handleWebhook } from "./handler.ts";

const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const db = new BackendDb(supabaseRpc(supabase));

Deno.serve((req: Request) => handleWebhook(req, { db, secret: Deno.env.get("SHOPIFY_API_SECRET") }));
