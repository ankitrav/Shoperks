// Real client for /api/admin/* (same origin; Vercel rewrites to the Supabase `admin` function).
import { idToken } from '../lib/bridge';
import { AdminApi, ApiError, BrandFilter, BrandRule, HostSettings, MetricsQuery } from './types';

const BASE = '/api/admin';

export async function req<T>(method: string, path: string, body?: unknown, retry = true): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  const token = await idToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(BASE + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'omit',
    });
  } catch {
    throw new ApiError(0, 'network');
  }
  // 401 invalid_session: App Bridge refreshes the ID token; retry once with a fresh one.
  if (res.status === 401 && retry) return req<T>(method, path, body, false);
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    /* empty body */
  }
  if (!res.ok) throw new ApiError(res.status, (data && data.error) || `http_${res.status}`);
  return data as T;
}

let categoriesCache: Promise<any> | null = null;

export const httpApi: AdminApi = {
  bootstrap: () => req('GET', '/bootstrap'),
  categories: () => {
    if (!categoriesCache) {
      categoriesCache = req('GET', '/categories');
      categoriesCache.catch(() => (categoriesCache = null));
    }
    return categoriesCache;
  },
  saveCategories: (categories) => req('POST', '/onboarding/category', { categories }),
  completeOnboarding: () => req('POST', '/onboarding/complete'),
  getSettings: () => req('GET', '/host/settings'),
  putSettings: (patch: Partial<HostSettings>) => req('PUT', '/host/settings', patch),
  brands: (filter: BrandFilter = 'all') => req('GET', `/host/brands?filter=${filter}`),
  setBrandRule: (brandId: string, rule: BrandRule) => req('PUT', `/host/brands/${encodeURIComponent(brandId)}`, { rule }),
  metrics: (q: MetricsQuery) =>
    req('GET', `/metrics?role=${q.role}&from=${q.from}&to=${q.to}&groupBy=${q.groupBy}` +
      (q.dealId ? `&dealId=${encodeURIComponent(q.dealId)}` : '')),
};
