import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { api, MOCK } from './api';
import type { Bootstrap, Category } from './api/types';
import { isEmbedded } from './lib/bridge';
import { Route, href, linkClick, navigate, useRoute } from './lib/router';
import { AppCtx, AppState } from './store';
import { Banner, Button, Card, Skel } from './ui/kit';
import { Toasts } from './ui/toast';
import { Home, HomeSkeleton } from './screens/Home';
import { Onboarding } from './screens/Onboarding';
import { HostOffers } from './screens/HostOffers';
import { Settings } from './screens/Settings';
import { Privacy } from './screens/Privacy';
import { Help } from './screens/Help';
import { MyOffers } from './screens/MyOffers';
import { OfferForm } from './screens/OfferForm';
import { BrandForm } from './screens/BrandForm';
import { OfferResults } from './screens/OfferResults';

const NAV: { route: Route; label: string }[] = [
  { route: '/', label: 'Home' },
  { route: '/offers', label: 'Offers on my store' },
  { route: '/my-offers', label: 'My offers' },
  { route: '/settings', label: 'Settings' },
];

function AdminNav() {
  // Inside the Shopify admin, App Bridge renders this in the admin sidebar / mobile app menu.
  return (
    <s-app-nav>
      <s-link href="/app/" rel="home">
        Home
      </s-link>
      <s-link href="/app/offers">Offers on my store</s-link>
      <s-link href="/app/my-offers">My offers</s-link>
      <s-link href="/app/settings">Settings</s-link>
    </s-app-nav>
  );
}

function LocalNav(props: { route: Route }) {
  // Outside the admin (mock mode / local preview) we draw a simple nav so every page is reachable.
  return (
    <nav class="localnav" aria-label="Shoperks">
      <span class="localnav-brand">Shoperks{MOCK ? ' (mock data)' : ''}</span>
      <ul>
        {NAV.map((n) => (
          <li key={n.route}>
            <a href={href(n.route)} onClick={linkClick(n.route)} aria-current={props.route === n.route ? 'page' : undefined}>
              {n.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function App() {
  const route = useRoute();
  const [boot, setBootState] = useState<Bootstrap | null>(null);
  const [error, setError] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [categories, setCategories] = useState<Category[] | null>(null);
  const redirected = useRef(false);
  const embedded = isEmbedded();

  const reloadBoot = useCallback(async () => {
    try {
      const b = await api.bootstrap();
      setBootState(b);
      setError(false);
      return b;
    } catch (e) {
      console.warn('[Shoperks] bootstrap failed', e);
      return null;
    }
  }, []);

  const first = useCallback(async () => {
    setRetrying(true);
    // Staging 2026-12-15: a first open once failed and "Try again" worked. A cold backend (token exchange and
    // shop profile on the first /bootstrap) or a slow App Bridge token can fail the first call, so retry twice
    // quietly (about 1 s, then 3 s) before showing the error card.
    let b = await reloadBoot();
    for (const wait of [1000, 3000]) {
      if (b) break;
      await new Promise((r) => setTimeout(r, wait));
      b = await reloadBoot();
    }
    setRetrying(false);
    if (!b) {
      setError(true);
      return;
    }
    // Fresh install: start the setup guide once per app load.
    if (!redirected.current && b.onboarding.step === 1 && route === '/') navigate('/onboarding', true);
    redirected.current = true;
  }, [reloadBoot, route]);

  useEffect(() => {
    first();
    // Cacheable list (1 day); fetched in parallel so screens that need it render without a layout jump.
    api.categories().then(setCategories, () => {});
  }, []);

  const loadCategories = useCallback(async () => {
    if (categories) return categories;
    const c = await api.categories();
    setCategories(c);
    return c;
  }, [categories]);

  useEffect(() => {
    document.title = `Shoperks: ${route === '/onboarding' ? 'Setup' : NAV.find((n) => n.route === route)?.label || (route === '/my-offers/offer' ? 'Offer' : route === '/my-offers/results' ? 'Offer results' : route === '/my-offers/brand' ? 'Brand details' : route === '/privacy' ? 'What we share' : 'Help')}`;
  }, [route]);

  if (error && !boot) {
    return (
      <main class="page" id="main">
        <h1 class="sr-only">Shoperks</h1>
        <Banner tone="critical" title="We couldn't load Shoperks">
          Something went wrong on our side, or your internet is down. Your settings are safe.
        </Banner>
        <Card>
          <p>Try again in a moment. If this keeps happening, email us at shoperks.tech@gmail.com.</p>
          <p class="mt">
            <Button variant="primary" loading={retrying} onClick={first}>
              Try again
            </Button>
          </p>
        </Card>
      </main>
    );
  }

  if (!boot) {
    return (
      <>
        {!embedded && <LocalNav route={route} />}
        {route === '/' ? <HomeSkeleton /> : <GenericSkeleton />}
      </>
    );
  }

  const state: AppState = {
    boot,
    setBoot: (fn) => setBootState((b) => (b ? fn(b) : b)),
    reloadBoot,
    categories,
    loadCategories,
  };

  const screen =
    route === '/onboarding' ? <Onboarding /> :
    route === '/offers' ? <HostOffers /> :
    route === '/my-offers' ? <MyOffers /> :
    route === '/my-offers/offer' ? <OfferForm /> :
    route === '/my-offers/brand' ? <BrandForm /> :
    route === '/my-offers/results' ? <OfferResults /> :
    route === '/settings' ? <Settings /> :
    route === '/privacy' ? <Privacy /> :
    route === '/help' ? <Help /> :
    <Home />;

  return (
    <AppCtx.Provider value={state}>
      {embedded ? <AdminNav /> : route !== '/onboarding' && <LocalNav route={route} />}
      {screen}
      <Toasts />
    </AppCtx.Provider>
  );
}

function GenericSkeleton() {
  return (
    <main class="page" aria-busy="true">
      <h1 class="sr-only">Loading Shoperks</h1>
      <div class="page-head">
        <Skel w="200px" h={28} />
      </div>
      <div class="card">
        <Skel w="40%" h={18} />
        <Skel h={14} class="mt" />
        <Skel w="80%" h={14} class="mt" />
      </div>
      <div class="card">
        <Skel w="30%" h={18} />
        <Skel h={120} class="mt" />
      </div>
    </main>
  );
}
