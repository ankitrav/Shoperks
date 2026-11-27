// Shop-level settings metafield read by the Thank You extension (no network access there).
// Contract agreed with builder B: namespace "$app:shoperks", key "config", type json,
// value {"enabled": boolean}. A missing metafield means "on".
// For WP4 PUT /host/settings: call setConfigMetafield(ctx.graphql, shopGid, offersEnabled) when
// offersEnabled changes.

export const CONFIG_METAFIELD = { namespace: "$app:shoperks", key: "config", type: "json" } as const;

export const METAFIELDS_SET_MUTATION = `mutation ShoperksConfig($metafields: [MetafieldsSetInput!]!) {
  metafieldsSet(metafields: $metafields) { metafields { id } userErrors { field message code } }
}`;

// deno-lint-ignore no-explicit-any
type Graphql = <T = any>(query: string, variables?: Record<string, unknown>) => Promise<T>;

export function configMetafieldInput(shopGid: string, enabled: boolean) {
  return { ownerId: shopGid, ...CONFIG_METAFIELD, value: JSON.stringify({ enabled }) };
}

export async function setConfigMetafield(graphql: Graphql, shopGid: string, enabled: boolean): Promise<void> {
  if (!/^gid:\/\/shopify\/Shop\/\d+$/.test(shopGid)) throw new Error("invalid shop gid");
  const d = await graphql<{ metafieldsSet: { userErrors: { message: string }[] } }>(
    METAFIELDS_SET_MUTATION, { metafields: [configMetafieldInput(shopGid, enabled)] },
  );
  const errs = d?.metafieldsSet?.userErrors ?? [];
  if (errs.length) throw new Error(`metafieldsSet: ${errs.map((e) => e.message).join("; ")}`);
}
