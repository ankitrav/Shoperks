// Minimal history router under /app. Keeps the query string (Shopify's host/shop params, or ?mock=)
// on every navigation. App Bridge nav links (s-app-nav) update history and fire popstate.
import { useEffect, useState } from 'preact/hooks';

export const BASE = '/app';
export type Route = '/' | '/onboarding' | '/offers' | '/settings' | '/privacy' | '/help'
  | '/my-offers' | '/my-offers/offer' | '/my-offers/brand' // WP8
  | '/my-offers/results'; // WP11
const ROUTES: Route[] = ['/', '/onboarding', '/offers', '/settings', '/privacy', '/help', '/my-offers', '/my-offers/offer', '/my-offers/brand',
  '/my-offers/results'];

export function currentRoute(): Route {
  let p = location.pathname.startsWith(BASE) ? location.pathname.slice(BASE.length) : location.pathname;
  p = p.replace(/\/+$/, '') || '/';
  return (ROUTES as string[]).includes(p) ? (p as Route) : '/';
}

export function href(route: Route): string {
  return BASE + (route === '/' ? '/' : route) + location.search;
}

const listeners = new Set<() => void>();

export function navigate(route: Route, replace = false) {
  history[replace ? 'replaceState' : 'pushState'](null, '', href(route));
  listeners.forEach((l) => l());
  window.scrollTo(0, 0);
}

export function useRoute(): Route {
  const [r, setR] = useState<Route>(currentRoute());
  useEffect(() => {
    const on = () => setR(currentRoute());
    listeners.add(on);
    addEventListener('popstate', on);
    return () => {
      listeners.delete(on);
      removeEventListener('popstate', on);
    };
  }, []);
  return r;
}

/** Click handler for in-app links: keeps modifier clicks (new tab) working. */
export function linkClick(route: Route) {
  return (e: MouseEvent) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(route);
  };
}
