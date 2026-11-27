# Shoperks v2 admin UI (Update 1)

Embedded merchant admin: WP3 (SPA shell), UI side of WP4 (setup guide, controls, What we share) and WP6 (Home numbers).
Source: `admin-app/`. Production build output: `portal-site/app/` (served at `shoperks.in/app`).

## Run it

```bash
cd admin-app && npm install && npm run mock        # mock data, http://127.0.0.1:4173/app/
```

Pick a mock scenario with `?mock=` on any page: `default`, `new` (fresh install), `waiting` (banner not added),
`empty` (no orders yet), `error` (numbers fail), `down` (whole app fails), `slow` (5 s per call), `off`
(offers switched off), `fail-save` (saves fail). In `waiting`, the banner turns green about 8 s after
"Open the editor" is clicked.

| Command | What it does |
|---|---|
| `npm run build` | Production build to `../portal-site/app/` (real API, App Bridge). Fails if JS is over 60 KB gzip. |
| `npm run build:mock` | Mock build to `dist-mock/app/` (fixtures, no App Bridge). Not committed. |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run check` | Headless Chrome check of every screen at 1280 px and 390 px (needs Playwright; set `PLAYWRIGHT_PATH`, `CHROME_PATH` if not installed locally). Screenshots go to `docs/v2/ui/screenshots/`. |

## What ships in Update 1

Nav (App Bridge `s-app-nav` in the admin; a simple top nav outside it): **Home**, **Offers on my store**, **Settings**.
What we share and Help are reached from every page footer, the "Need help?" link and Settings.

| Screen | Path | Notes |
|---|---|---|
| Setup guide | `/app/onboarding` | 3 steps (SCOPE 9): What do you sell (1 to 3 of the 27 categories), Add the banner (deep link to the checkout editor, polls `/bootstrap` every 5 s, "Didn't work?" help, stuck card after 90 s), You're all set (preview, links). Every step can be skipped. Fresh installs (step 1) land here once per load. |
| Home | `/app/` | Banner health, "Finish setup" card, 4 numbers (Saw the banner, Clicked, Claimed a coupon, Claim rate = claims / clicks), change vs previous period, sparkline, claims chart with text summary and table, top 3 partner offers. Last 30 days renders straight from `bootstrap.summary30d`. |
| Offers on my store | `/app/offers` | Master on/off (saves at once, Undo), Shops like yours (hidden by default; "Allow them anyway (they will show last)"), Hide these kinds of shops, Let me OK new shops first, how many offers, partner shop list with Allow/Block/Unblock (optimistic, Undo), live preview. Other changes use a save bar. |
| Settings | `/app/settings` | What you sell (change), Show offers state, Publish offers marked **Coming soon**, banner status + checkout editor link + Check again, restart setup guide. |
| What we share | `/app/privacy` | Plain-language data page written for what U1 really does. |
| Help | `/app/help` | 6 questions, email. |

Not built (U2/U3): My offers, Earnings, Billing, "Used the coupon" and "You earned" tiles, roles step in setup.
Only shown as "Coming soon" in Settings.

## Decisions and deviations

- **Polaris.** Polaris web components (`polaris.js`) could not be loaded here (Shopify CDN blocked in this sandbox), so their
  rendering and events could not be tested. Pages use a small Preact kit with Polaris tokens (`src/ui/kit.tsx`, `styles.css`),
  kept in one file so it can be swapped for `s-*` components once verified in the admin. App Bridge pieces are real:
  `app-bridge.js` first in `<head>`, `shopify-api-key` meta, `s-app-nav`, `shopify.idToken()`, `shopify.toast`.
- **No storage.** No cookies, localStorage or sessionStorage (UX 5.5 suggested sessionStorage; dropped). Bootstrap and
  categories are cached in memory only.
- **Source folder** is `admin-app/` (SCOPE says `admin-ui/`).
- **Vercel.** `portal-site/vercel.json` holds the rewrite (`/api/admin/*` to the `admin` function), SPA fallback for `/app/*`,
  immutable caching for hashed assets and `frame-ancestors https://*.myshopify.com https://admin.shopify.com`. It must be merged
  into the `shoperks-website` repo's `vercel.json` together with `portal-site/app/`; nothing was deployed.
- Categories (`/categories`) are fetched in parallel with `/bootstrap` (cacheable list) so pages using them do not shift (CLS).
- Home default range is Last 30 days (UX said 7) so first paint needs only `/bootstrap`.

## API contract assumptions the backend must match

On top of SCOPE 6.1:
1. `bootstrap.shop.categories: string[]` (the merchant's 1 to 3 category codes).
2. `bootstrap.health?: "live" | "waiting" | "missing" | "not_added"` optional. If absent the UI derives it from
   `onboarding.blockSeen` and `summary30d.impressions` and can never show "missing".
3. `onboarding.step`: 1 = category not picked, 2 = category saved, 3 = finished. `POST /onboarding/category` is also used by
   Settings to change categories later and must not move step backwards.
4. `Metrics = {impressions, clicks, claims, serves?}`. Claim rate is computed client-side as claims / clicks.
5. `GET /metrics?groupBy=brand` rows: `key` = brandId plus `label` = brand name. `groupBy=day` rows: `key` = `YYYY-MM-DD` (UTC).
   Home makes 3 calls per range: current by day, previous period by day (totals used), current by brand.
6. `GET /host/brands` is called with `filter=all` only; tabs filter on the client. `reason` codes: `blocked`, `needs_ok`,
   `category_blocked`, `same_category`, `no_category`; anything else shows "Not showing right now".
7. `PUT /host/settings` accepts a partial body and returns the full `HostSettings`; `maxOffers` range 1 to 5.
8. `PUT /host/brands/:id {rule: null}` is used for Unblock.
9. Errors as `{error}`; on 401 the client retries once with a fresh ID token.

## Results (mock mode)

- JS: 19.5 KB gzip (56.6 KB raw), one file, plus 4.3 KB gzip HTML with inline CSS. Budget 60 KB.
- Headless Chrome, 19 screens x 2 widths: no console errors, no horizontal scroll, every control named, every field labelled,
  one h1 per page, no storage or cookies, CLS at most 0.073 (local LCP about 0.3 to 0.6 s), keyboard path through setup step 1.

## Pending: needs dev store

- App Bridge inside the admin iframe: `s-app-nav` links and history sync, `idToken()`, toast with Undo, 401 re-auth.
- Lighthouse inside admin (LCP, CLS, INP at p75), Chrome incognito (no third-party cookies).
- Checkout editor deep link params (WP0) and whether the preview ping fires before Save (copy already says
  "Make sure you tapped Save").
- `frame-ancestors` wildcard acceptable to Shopify's embedded checks, or switch to a per-shop header.
- Swap the component kit to Polaris web components if required for Built for Shopify review.
