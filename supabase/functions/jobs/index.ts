// Edge function `jobs`: scheduled work called by pg_cron/pg_net. Deploy with --no-verify-jwt
// (auth is the x-jobs-secret header, compared in constant time).
import { createClient } from "npm:@supabase/supabase-js@2";
import { importAesKey } from "../_shared/crypto.ts";
import { BackendDb, supabaseRpc } from "../_shared/db.ts";
import { TokenService } from "../_shared/tokens.ts";
import { handleJobs } from "./handler.ts";

const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const db = new BackendDb(supabaseRpc(supabase));

let tokenService: TokenService | null = null;
async function tokens(): Promise<TokenService> {
  if (!tokenService) {
    tokenService = new TokenService({
      db,
      key: await importAesKey(Deno.env.get("TOKEN_ENC_KEY")),
      clientId: Deno.env.get("SHOPIFY_API_KEY")!,
      clientSecret: Deno.env.get("SHOPIFY_API_SECRET")!,
    });
  }
  return tokenService;
}

Deno.serve((req: Request) => handleJobs(req, { db, jobsSecret: Deno.env.get("JOBS_SECRET"), tokens, env: Deno.env.toObject() }));
