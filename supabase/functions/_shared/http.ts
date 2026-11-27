// Small response helpers shared by the edge functions.

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
  });
}

export function errorJson(code: string, status: number, headers: Record<string, string> = {}): Response {
  return json({ error: code }, status, headers);
}

/** Path after the function name: "/functions/v1/admin/bootstrap" or "/admin/bootstrap" -> "/bootstrap". */
export function subPath(pathname: string, fnName: string): string {
  const i = pathname.indexOf(`/${fnName}`);
  const rest = i >= 0 ? pathname.slice(i + fnName.length + 1) : pathname;
  const p = rest.replace(/\/+$/, "");
  return p === "" ? "/" : p.startsWith("/") ? p : `/${p}`;
}

/** Logs without payloads or PII: only a label and an error message. */
export function logError(label: string, e: unknown, extra: Record<string, unknown> = {}) {
  console.error(label, { message: (e as Error)?.message ?? String(e), ...extra });
}
