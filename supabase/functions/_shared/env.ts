// Which backend is this (docs/v2/STAGING.md 4.3)? The admin writes the extension's endpoint choice into the
// $app:shoperks/config metafield, so a backend must never write a config that points buyers at another
// backend. Production is recognised by its SUPABASE_URL (set by Supabase per project, not by us);
// staging must say so explicitly (secret SHOPERKS_ENV=staging) and must not carry the production client id.
// Anything else is "misconfigured" and every metafield write fails (500 misconfigured_env).

export const PROD_SUPABASE_REF = "uaokecumrzewyrtxzxov";
export const PROD_CLIENT_ID = "f8fafa2631a520fdb037fa9649af2d95";

export type ShoperksEnv = "prod" | "staging" | "misconfigured";

export class MisconfiguredEnvError extends Error {
  constructor() {
    super("misconfigured_env: SHOPERKS_ENV does not match this Supabase project");
    this.name = "MisconfiguredEnvError";
  }
}

export function isProdSupabaseUrl(url: string | undefined | null): boolean {
  if (!url) return false;
  try {
    return new URL(url).hostname === `${PROD_SUPABASE_REF}.supabase.co`;
  } catch {
    return false;
  }
}

export function resolveShoperksEnv(o: { supabaseUrl?: string | null; shoperksEnv?: string | null; apiKey?: string | null }): ShoperksEnv {
  const prodUrl = isProdSupabaseUrl(o.supabaseUrl);
  const env = (o.shoperksEnv ?? "").trim();
  if (env === "staging") {
    return !prodUrl && !!o.apiKey && o.apiKey !== PROD_CLIENT_ID ? "staging" : "misconfigured";
  }
  if (env === "" || env === "prod" || env === "production") return prodUrl ? "prod" : "misconfigured";
  return "misconfigured";
}
