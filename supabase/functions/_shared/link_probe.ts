// Discount link probe (SCOPE_U2 5.1): does https://{host}/discount/<code>?redirect=/ behave like the Online Store?
// Requests a made-up code (never a real one) with redirect: manual. 'auto' only for a 3xx whose Location is on
// the same host (or relative) with path "/". Anything else (404, a 200 page, another host, /password on a
// locked store, network error, timeout) is 'copy'. Online Store behaviour: an unknown code still redirects.

import { HOST_RE, type LinkMode } from "./links.ts";

export const PROBE_CODE = "SPPROBE";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface ProbeResult {
  mode: LinkMode;
  status: number | null;
  why: string;
}

export async function probeDiscountLink(host: string, fetchFn: FetchLike, timeoutMs = 5000): Promise<ProbeResult> {
  const h = String(host ?? "").trim().toLowerCase();
  if (!HOST_RE.test(h)) return { mode: "copy", status: null, why: "bad_host" };
  const url = `https://${h}/discount/${PROBE_CODE}?redirect=%2F`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      method: "GET", redirect: "manual", signal: ctrl.signal,
      headers: { "User-Agent": "ShoperksLinkCheck/1.0", Accept: "text/html" },
    });
    try { await res.body?.cancel(); } catch { /* ignore */ }
    if (res.status < 300 || res.status > 399) return { mode: "copy", status: res.status, why: "not_redirect" };
    const loc = res.headers.get("location");
    if (!loc) return { mode: "copy", status: res.status, why: "no_location" };
    let target: URL;
    try {
      target = new URL(loc, `https://${h}/`);
    } catch {
      return { mode: "copy", status: res.status, why: "bad_location" };
    }
    if (target.hostname.toLowerCase() !== h) return { mode: "copy", status: res.status, why: "other_host" };
    if (target.pathname !== "/") return { mode: "copy", status: res.status, why: "other_path" };
    return { mode: "auto", status: res.status, why: "ok" };
  } catch (e) {
    return { mode: "copy", status: null, why: (e as Error)?.name === "AbortError" ? "timeout" : "network" };
  } finally {
    clearTimeout(timer);
  }
}
