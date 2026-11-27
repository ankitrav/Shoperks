// Edge function `admin`: embedded admin API, auth = Shopify ID token (not a Supabase JWT).
// Deploy with --no-verify-jwt. Secrets: SHOPIFY_API_KEY, SHOPIFY_API_SECRET, TOKEN_ENC_KEY,
// optional SHOPIFY_REQUIRED_SCOPES (U1: empty).
import { createClient } from "npm:@supabase/supabase-js@2";
import { importAesKey } from "../_shared/crypto.ts";
import { BackendDb, supabaseRpc } from "../_shared/db.ts";
import { TokenService } from "../_shared/tokens.ts";
import { handleAdmin } from "./handler.ts";

const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const db = new BackendDb(supabaseRpc(supabase));
const apiKey = Deno.env.get("SHOPIFY_API_KEY") ?? "f8fafa2631a520fdb037fa9649af2d95";
const apiSecret = Deno.env.get("SHOPIFY_API_SECRET") ?? "";

let tokenService: TokenService | null = null;
async function tokens(): Promise<TokenService> {
  if (!tokenService) {
    tokenService = new TokenService({
      db, key: await importAesKey(Deno.env.get("TOKEN_ENC_KEY")), clientId: apiKey, clientSecret: apiSecret,
    });
  }
  return tokenService;
}

Deno.serve((req: Request) =>
  handleAdmin(req, { db, tokens, apiKey, apiSecret, requiredScopes: Deno.env.get("SHOPIFY_REQUIRED_SCOPES") ?? "" })
);
