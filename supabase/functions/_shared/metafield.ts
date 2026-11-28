// Shop-level settings metafield read by the Thank You extension (no network access there).
// Contract agreed with builder B: namespace "$app:shoperks", key "config", type json,
// value {"enabled": boolean}. Strictly opt-in (review H1): the banner shows only for {"enabled": true};
// a missing or unreadable metafield means hidden. admin/host.ts writes true only while the shop is live
// (category saved, offers on) and re-syncs it on /bootstrap (writeBanner, syncBanner).
// Environments (docs/v2/STAGING.md 4.1, 4.3): production writes exactly {"enabled": boolean} (unchanged);
// the staging backend adds "env":"staging" so the shared extension bundle uses the staging endpoints; a
// misconfigured backend writes nothing.
import { MisconfiguredEnvError, type ShoperksEnv } from "./env.ts";

export const CONFIG_METAFIELD = { namespace: "$app:shoperks", key: "config", type: "json" } as const;

export const METAFIELDS_SET_MUTATION = `mutation ShoperksConfig($metafields: [MetafieldsSetInput!]!) {
  metafieldsSet(metafields: $metafields) { metafields { id } userErrors { field message code } }
}`;

// deno-lint-ignore no-explicit-any
type Graphql = <T = any>(query: string, variables?: Record<string, unknown>) => Promise<T>;

export function configValue(enabled: boolean, env: ShoperksEnv = "prod"): string {
  if (env === "prod") return JSON.stringify({ enabled });
  if (env === "staging") return JSON.stringify({ enabled, env: "staging" });
  throw new MisconfiguredEnvError();
}

export function configMetafieldInput(shopGid: string, enabled: boolean, env: ShoperksEnv = "prod") {
  return { ownerId: shopGid, ...CONFIG_METAFIELD, value: configValue(enabled, env) };
}

export async function setConfigMetafield(graphql: Graphql, shopGid: string, enabled: boolean, env: ShoperksEnv = "prod"): Promise<void> {
  const input = configMetafieldInput(shopGid, enabled, env); // throws before any Shopify call when misconfigured
  if (!/^gid:\/\/shopify\/Shop\/\d+$/.test(shopGid)) throw new Error("invalid shop gid");
  const d = await graphql<{ metafieldsSet: { userErrors: { message: string }[] } }>(
    METAFIELDS_SET_MUTATION, { metafields: [input] },
  );
  const errs = d?.metafieldsSet?.userErrors ?? [];
  if (errs.length) throw new Error(`metafieldsSet: ${errs.map((e) => e.message).join("; ")}`);
}
