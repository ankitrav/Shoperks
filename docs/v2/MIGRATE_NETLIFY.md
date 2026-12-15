# Move www.shoperks.in from Vercel to Netlify (then cancel Vercel Pro)

Written 2026-12-15. Priority: founder upgraded Vercel to Pro on 2026-12-15 only because Hobby forbids commercial use;
Netlify's free plan allows it. Goal: cancel Vercel Pro as soon as production can change.

**When:** staging now (staging is not frozen during review). Production the first day production may change: right
after App Review approves U1 + U2 (never while a version is in review: SUBMISSION_PLAN section 5). If the review drags
past the first Vercel bill, the bill is about USD 20; do not risk the review to save it.

What the site needs (in `portal-site/_redirects` and `portal-site/_headers`, the same rules as `portal-site/vercel.json`;
these two files work for Git and drag-and-drop deploys, unlike `netlify.toml`):
1. `/api/admin/*` proxied to the Supabase `admin` function (same origin for the embedded admin).
2. `frame-ancestors` CSP on `/app` so Shopify can show the admin inside its pages.
3. Every `/app/...` route serves `/app/index.html`; hashed assets cached for a year.
4. `no-referrer` on the buyer pages.

## A. Before (founder, 10 minutes)

1. Netlify account (free plan). Check its data processing agreement covers the free plan (LEGAL_REVIEW D8); if not,
   tell Claude before going on.
2. Note where shoperks.in's DNS is managed (GoDaddy or Vercel) and log in there.

## B. Staging rehearsal (founder runs, about 1 hour, during the review)

1. `scripts/build-staging.sh` (done 2026-12-15) also writes `_redirects` (staging admin function), `_headers` (plus
   `noindex`) and `legal/`. Run it on the Mac.
2. Netlify: Add new site, Deploy manually, drag the `dist-staging` folder. Note the `*.netlify.app` address.
3. Point Shoperks Dev's `application_url` at the Netlify address for the test (`shopify.app.dev.toml`, `npm run
   deploy:staging`, re-add the block: lesson 2).
4. Check, on the staging stores:
   - the admin opens inside Shopify (Home numbers load, Settings saves): proves the proxy and the CSP;
   - `curl -sI https://<site>.netlify.app/app/` shows `content-security-policy: frame-ancestors ...`;
   - the rewards page from a staging order claims a code; `/legal/...` pages and `/rewards-privacy.html` load;
   - Supabase admin function logs: requests arrive with `Authorization` (the session token survives the proxy).
5. Put Shoperks Dev back on its Vercel staging URL, or keep Netlify for staging if all passed.

## C. Production switch (founder, about 1 hour, after approval)

1. shoperks-website repo: copy `portal-site/_redirects` and `portal-site/_headers` into `public/`. Netlify: Import from
   Git, the repo, publish directory `public`, no build command. Deploy. Open the `*.netlify.app` address and repeat B.4 on
   the review stores before touching DNS.
2. Netlify: Domain management, add `www.shoperks.in` and `shoperks.in`. Use the DNS values Netlify shows (www: CNAME to
   the site; apex: Netlify's record). Change them at the DNS host. Keep the Vercel project until step 4 passes.
3. Wait until `https://www.shoperks.in` serves Netlify's certificate (Netlify shows "HTTPS: enabled"); usually under
   an hour.
4. Repeat B.4 on production: admin on Store A and Store B, a real claim, `/legal/` pages, privacy policy. No change to
   the Shopify app (same domain, same URLs).
5. Vercel: remove the shoperks.in domains from the project, then Settings, Billing, downgrade to Hobby (cancels Pro).
   The Pro screen mentioned a trial: check the trial or first billing date there on day one, so the switch lands before it.
   `shoperks-staging` and `namescore-ai` stay on Hobby; delete `shoperks-website` on Vercel after a week of no traffic.
6. Docs: ROLLOUT_U2 section 7 and CLAUDE.md say Netlify instead of Vercel; delete `portal-site/vercel.json` once nothing
   reads it (`scripts/build-staging.sh` first). Privacy policy service providers: replace Vercel with Netlify, as a new
   policy date (policy change, LEGAL_REVIEW D8).

Roll back: point DNS back to Vercel's values (keep them written down before step 2).
