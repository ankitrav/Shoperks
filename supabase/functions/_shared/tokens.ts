// Expiring offline tokens: token exchange, refresh, encrypted storage, single-flight lease.
// https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/token-exchange
// https://shopify.dev/docs/apps/build/authentication-authorization/access-token-types/offline-access-tokens
//
// Rules (SCOPE 3, auth details 4 to 6):
// - Access token lives ~1 h, refresh token ~90 d. Refresh when the access token expires within 5 min.
// - A concurrent exchange and refresh invalidate each other, so both run under one DB lease
//   (fn_shop_token_lease). Losers wait 1 s and re-read the stored token.
// - Tokens are AES-256-GCM encrypted before they reach the DB, bound to the shop id via AAD.

import type { BackendDb, EncryptedToken } from "./db.ts";
import { decryptFromBase64, encryptToBase64 } from "./crypto.ts";

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface TokenDeps {
  db: BackendDb;
  key: CryptoKey;
  clientId: string;
  clientSecret: string;
  fetch?: FetchFn;
  now?: () => number;                  // ms
  sleep?: (ms: number) => Promise<void>;
  holder?: string;                     // lease holder label (diagnostics only)
}

export interface AccessToken {
  accessToken: string;
  scopes: string;
  expiresAt: Date;
}

export class TokenUnavailableError extends Error {
  reason: string;
  constructor(reason: string) {
    super(`shopify token unavailable: ${reason}`);
    this.reason = reason;
  }
}

const REFRESH_MARGIN_MS = 5 * 60 * 1000;
const LEASE_SECONDS = 20;
const WAIT_MS = 1000;
const MAX_WAITS = 8;
// Refresh answers that mean "this refresh token is dead" (not a transient error).
const REFRESH_REJECTED = /^(invalid_grant|invalid_request|invalid_client|http_400|http_401|http_403)$/;

interface TokenResponse {
  access_token: string;
  expires_in?: number;
  refresh_token?: string;
  refresh_token_expires_in?: number;
  scope?: string;
}

/** Splits a Shopify scope string; write_x implies read_x. */
export function parseScopes(s: string | null | undefined): Set<string> {
  const out = new Set<string>();
  for (const part of String(s ?? "").split(",")) {
    const p = part.trim();
    if (!p) continue;
    out.add(p);
    const m = /^(unauthenticated_)?write_(.+)$/.exec(p);
    if (m) out.add(`${m[1] ?? ""}read_${m[2]}`);
  }
  return out;
}

/** Required scopes not covered by the granted ones (write_x covers read_x). */
export function missingScopes(granted: string, required: string): string[] {
  const g = parseScopes(granted);
  return String(required ?? "").split(",").map((x) => x.trim()).filter((x) => x && !g.has(x));
}

export class TokenService {
  d: Required<Omit<TokenDeps, "holder">> & { holder: string };

  constructor(deps: TokenDeps) {
    this.d = {
      fetch: (i, init) => fetch(i, init),
      now: () => Date.now(),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      holder: crypto.randomUUID(),
      ...deps,
    } as TokenService["d"];
  }

  private aad(shopId: number, kind: "access" | "refresh") {
    return `shop:${shopId}:${kind}`;
  }

  private async decrypt(t: EncryptedToken): Promise<{ access: string; refresh: string }> {
    return {
      access: await decryptFromBase64(this.d.key, t.accessEnc, this.aad(t.shopId, "access")),
      refresh: await decryptFromBase64(this.d.key, t.refreshEnc, this.aad(t.shopId, "refresh")),
    };
  }

  private fresh(t: EncryptedToken | null, requiredScopes: string): boolean {
    if (!t) return false;
    if (t.accessExpiresAt.getTime() - this.d.now() <= REFRESH_MARGIN_MS) return false;
    return missingScopes(t.scopes, requiredScopes).length === 0;
  }

  private async store(shopId: number, r: TokenResponse): Promise<AccessToken> {
    const now = this.d.now();
    if (!r.access_token || !r.refresh_token) throw new TokenUnavailableError("non_expiring_token_returned");
    const accessExpiresAt = new Date(now + (r.expires_in ?? 3600) * 1000);
    const refreshExpiresAt = new Date(now + (r.refresh_token_expires_in ?? 90 * 86400) * 1000);
    const scopes = r.scope ?? "";
    await this.d.db.putToken({
      shopId,
      accessEnc: await encryptToBase64(this.d.key, r.access_token, this.aad(shopId, "access")),
      accessExpiresAt,
      refreshEnc: await encryptToBase64(this.d.key, r.refresh_token, this.aad(shopId, "refresh")),
      refreshExpiresAt,
      scopes,
    });
    return { accessToken: r.access_token, scopes, expiresAt: accessExpiresAt };
  }

  private async post(shop: string, body: Record<string, string>): Promise<TokenResponse> {
    const res = await this.d.fetch(`https://${shop}/admin/oauth/access_token`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const code = /invalid_subject_token|invalid_grant|invalid_request|invalid_client/.exec(text)?.[0] ?? `http_${res.status}`;
      throw new TokenUnavailableError(code);
    }
    return await res.json() as TokenResponse;
  }

  /** Token exchange with an ID token (embedded admin request). Caller must hold the lease. */
  private exchangeRaw(shop: string, idToken: string): Promise<TokenResponse> {
    return this.post(shop, {
      client_id: this.d.clientId,
      client_secret: this.d.clientSecret,
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: idToken,
      subject_token_type: "urn:ietf:params:oauth:token-type:id_token",
      requested_token_type: "urn:shopify:params:oauth:token-type:offline-access-token",
      expiring: "1",
    });
  }

  /** Token exchange; if Shopify refuses it too, the dead stored token is deleted. Caller holds the lease. */
  private async exchangeOrDrop(shop: string, shopId: number, idToken: string): Promise<TokenResponse> {
    try {
      return await this.exchangeRaw(shop, idToken);
    } catch (e) {
      if (e instanceof TokenUnavailableError) await this.d.db.deleteToken(shopId).catch(() => {});
      throw e;
    }
  }

  /** Refresh with the stored refresh token. Caller must hold the lease. */
  private refreshRaw(shop: string, refreshToken: string): Promise<TokenResponse> {
    return this.post(shop, {
      client_id: this.d.clientId,
      client_secret: this.d.clientSecret,
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    });
  }

  /**
   * Returns a usable access token for the shop.
   * - fresh stored token with the required scopes: returned as is (no Shopify call)
   * - otherwise, under the lease: token exchange when an ID token is available and (no token, scopes
   *   changed, or refresh token expired); else refresh with the refresh token.
   * - background callers (no ID token) can only refresh.
   */
  async getAccessToken(
    shop: string, shopId: number,
    opts: { idToken?: string; requiredScopes?: string; force?: boolean; forceExchange?: boolean } = {},
  ): Promise<AccessToken> {
    // forceExchange (needs an ID token): the stored access token was rejected (GraphQL 401), so skip
    // the stored and refreshed tokens and exchange the ID token for a new one.
    if (opts.forceExchange && !opts.idToken) throw new TokenUnavailableError("no_id_token");
    const required = opts.requiredScopes ?? "";
    for (let attempt = 0; attempt <= MAX_WAITS; attempt++) {
      const current = await this.d.db.getToken(shopId);
      if (!opts.force && !opts.forceExchange && this.fresh(current, required)) {
        const { access } = await this.decrypt(current!);
        return { accessToken: access, scopes: current!.scopes, expiresAt: current!.accessExpiresAt };
      }
      const won = await this.d.db.lease(shopId, LEASE_SECONDS, this.d.holder);
      if (!won) {
        await this.d.sleep(WAIT_MS);
        opts = { ...opts, force: false }; // someone else is refreshing; accept their result
        continue;
      }
      try {
        // Re-read under the lease: another holder may have just stored a fresh token.
        const t = await this.d.db.getToken(shopId, false);
        if (!opts.force && !opts.forceExchange && this.fresh(t, required)) {
          const { access } = await this.decrypt(t!);
          return { accessToken: access, scopes: t!.scopes, expiresAt: t!.accessExpiresAt };
        }
        const refreshUsable = t && t.refreshExpiresAt.getTime() - this.d.now() > REFRESH_MARGIN_MS;
        const scopesChanged = t ? missingScopes(t.scopes, required).length > 0 : true;
        let r: TokenResponse;
        if (opts.idToken && opts.forceExchange) {
          r = await this.exchangeOrDrop(shop, shopId, opts.idToken);
        } else if (opts.idToken && (!t || !refreshUsable || scopesChanged)) {
          r = await this.exchangeRaw(shop, opts.idToken);
        } else if (t && refreshUsable) {
          const { refresh } = await this.decrypt(t);
          try {
            r = await this.refreshRaw(shop, refresh);
          } catch (e) {
            // Refresh token rejected (revoked, or a reinstall issued new tokens elsewhere). With an ID
            // token in hand, fall back to token exchange once instead of failing for up to 90 days (M4).
            if (!opts.idToken || !(e instanceof TokenUnavailableError) || !REFRESH_REJECTED.test(e.reason)) throw e;
            r = await this.exchangeOrDrop(shop, shopId, opts.idToken);
          }
        } else {
          throw new TokenUnavailableError(t ? "refresh_token_expired" : "no_token");
        }
        return await this.store(shopId, r);
      } finally {
        await this.d.db.release(shopId).catch(() => {});
      }
    }
    throw new TokenUnavailableError("lease_timeout");
  }

  /** Keepalive: refresh now even if the access token is still valid. */
  refreshNow(shop: string, shopId: number): Promise<AccessToken> {
    return this.getAccessToken(shop, shopId, { force: true });
  }
}
