# Shoperks v2: merchant dashboard and onboarding (UX spec)

Status: draft for review, 2026-11-28. Owner: UI/UX agent.
Prototype: `docs/v2/ux/prototype/index.html` (open it in any browser, no network needed).
Screenshots: `docs/v2/ux/screenshots/`.

Design goal: a 15-year-old with no Shopify knowledge can install, set up and edit Shoperks in under 3 minutes, without help, without reading docs.

---

## 0. Assumptions (to align with docs/v2/SCOPE.md)

SCOPE.md did not exist when this spec was written. Everything below that depends on a scope or business decision is listed here, and marked **[A#]** where it appears. If SCOPE says otherwise, SCOPE wins and this spec gets updated.

| # | Assumption | Why it matters for UX |
|---|---|---|
| A1 | Words used in the UI: **"Show offers"** (internal term: host) and **"Publish offers"** (internal term: advertiser). The words "host" and "advertiser" never appear in merchant-facing copy. | Plain language. |
| A2 | Host earns a fixed amount **per claimed coupon** (prototype uses ₹5). Advertiser pays **per verified redemption** (prototype uses 10% of the order total, capped by the offer budget). | Earnings, Billing and offer form copy. |
| A3 | Launch plan is **free** (no monthly fee). Only usage charges for verified redemptions, billed through Shopify with a merchant-approved monthly spending limit (Shopify usage billing requires a capped amount). | Billing screen. |
| A4 | If a merchant does both, their earnings are **subtracted from their Shoperks bill first**; only the remainder is paid out. | Earnings and Billing show the same netting. |
| A5 | Payouts by bank transfer or UPI, monthly, minimum ₹1,000. PAN required, GSTIN optional (India first). | Payout details form. |
| A6 | Unique single-use codes are created on the advertiser's store by Shoperks via the Shopify discounts API (needs `write_discounts` scope). The merchant never types a code. | Offer form, install scopes screen. |
| A7 | Display currency is the store currency (₹ in the prototype). Shopify bills apps in USD or local billing currency; Billing shows what Shopify will charge. | Billing screen. |
| A8 | "Banner is live" status comes from two signals: (a) a **preview ping** fired by the banner's logo beacon when it renders inside the checkout editor (needs a small extension change: `/api/px?shop=..&preview=1` when order is unknown, instead of the static fallback logo), and (b) a **real impression** from a real order. There is no Shopify API to list checkout blocks. | Onboarding step 4, Home health card. |
| A9 | Banner text (title, body, button label) stays editable in the checkout editor block settings (as in v1) and is mirrored in Settings as read-only with a deep link, unless SCOPE moves it to our backend. | Settings screen. |
| A10 | New partner brands are allowed automatically unless the merchant turns on "Let me OK new brands first". Brands in the merchant's own category are hidden by default. | Offers on my store. |
| A11 | The admin UI is an embedded app built with App Bridge and Polaris web components, served as a static shell (Vercel or Shopify-hosted), calling Supabase edge functions with a session token. | Performance budget. |

---

## 1. Information architecture

### 1.1 Navigation (App Bridge `s-app-nav`, shows in the admin sidebar on desktop and the app menu in the Shopify mobile app)

1. **Home** (numbers, banner health, next step)
2. **Offers on my store** (what partner offers your buyers see)
3. **My offers** (offers you publish on other stores)
4. **Earnings** (money you earn, payouts)
5. **Billing** (what you pay, spending limit)
6. **Settings** (store type, roles, banner text, **What we share**, **Help**)

Six items, one level deep, no item hidden behind a role. Both role pages are always visible: if a role is off, the page shows a one-sentence explanation and a single "Turn on" button. This keeps the nav identical for every merchant (easier to support, easier to explain in a video) and lets host-only merchants discover publishing.

"What we share" and "Help" also have permanent shortcuts: a "Need help?" link in every page header, and a "What we share" link in the footer of every page.

### 1.2 Page anatomy (every page)

- Title bar: page title, one primary button (top right; full-width bottom button on mobile), at most one secondary button.
- Optional status banner (one at a time, highest severity wins).
- Content cards, single column on mobile, 2/3 + 1/3 on desktop where a preview helps.
- Footer: "What we share" and "Need help?" links.

### 1.3 States every screen implements

| State | Pattern |
|---|---|
| First run | Friendly empty state: illustration-free, one sentence, one button that starts the thing. |
| Loading | Skeleton of the real layout (same card sizes, no layout shift). Never a full-page spinner. |
| Empty (has setup, no data yet) | Explains what will appear and when ("Numbers show up after your first order with the banner"). |
| Error | Critical banner at top: what went wrong in plain words, "Try again" button, and the last good data stays visible marked "Last updated 10:42". Never a blank page. |
| Offline / slow | After 4 s, inline note "Still loading. Your internet may be slow." |
| Success | Toast, 4 s, with Undo for reversible actions (pause, block brand). |

---

## 2. User journeys

### 2.1 Show-offers only (host)

1. Installs from the App Store, approves scopes.
2. Onboarding: Welcome, Store type, Choose "Show offers", Add banner, Preview, Done (about 2 min 30 s).
3. Lands on Home with "Banner: waiting for first order" and a "Place a test order" tip.
4. First real buyer sees the banner. Home flips to "Live". Earnings start counting claims.
5. Later: blocks a brand in Offers on my store, adds payout details in Earnings when the first payout is near (banner prompts at ₹500 earned).

### 2.2 Publish-offers only (advertiser)

1. Installs, approves scopes (includes discounts so we can make codes).
2. Onboarding: Welcome, Store type, Choose "Publish offers", Banner step is **skipped** (shown as "Not needed"), Preview shows **their offer card** as buyers on other stores see it, Done with "Create my first offer".
3. Create offer: picks 10% off, keeps defaults, sets budget, Publish (about 60 s).
4. Billing asks once to approve a monthly spending limit in Shopify (Shopify's own approval screen).
5. Home shows impressions, claims, redemptions and spend for their offers.

### 2.3 Both (default selection)

1. Same as 2.1 plus "Create my first offer" on the Done step.
2. Home has a two-option switch at the top: "On my store" / "My offers on other stores". Same six numbers, same layout, different source.
3. Earnings and Billing both show the netting line: "Earned ₹1,240. Used to pay your Shoperks bill: ₹1,240. Bill left to pay: ₹380."

### 2.4 Stuck paths (designed, not afterthoughts)

| Where | Signal we detect | What we do |
|---|---|---|
| Add banner | No preview ping 90 s after they clicked "Open the editor" | Inline card: "Did not see it yet?" with 3 picture steps, "Show me a 40-second video", "Check again", and "Get a person to help" (email, or book a 10-minute call). |
| Add banner | Store is not on Checkout Extensibility / plan blocks Thank You page blocks | Plain message: "Your store's checkout can't show app banners yet. Here is what to do." with link to Shopify's upgrade page. No dead end: they can still Publish offers. |
| Anywhere in onboarding | User leaves | Progress is saved. Home shows "Finish setup (2 steps left)" card until done. |
| After a later app update | Impressions drop to 0 while orders continue for 24 h (lesson #2 in CLAUDE.md) | Home banner (warning): "Your banner may have been removed from the Thank You page. Add it back (1 minute)." + email. |
| Create offer | Budget lower than one likely redemption | Inline warning with suggested budget, never a blocking error. |
| Payout | Bank details fail validation (IFSC) | Field-level error with an example of a valid value. |

---

## 3. Onboarding (full-screen, inside the embedded app)

Layout: centered card (max 640 px), progress "Step 2 of 5" with a bar, Back link, one primary button at the bottom (sticky on mobile). "Need help?" link always top right. Keyboard: Enter submits the step, Esc does nothing (avoid accidental exits).

| Step | Screen | Primary action | Target time |
|---|---|---|---|
| 1 | **Welcome.** "Shoperks shows your buyers a thank-you gift from other shops, and shows your offers to their buyers." Three bullets: "Earn money from every gift claimed", "Get new customers, pay only when they buy", "Takes about 2 minutes. No code." | Let's start | 10 s |
| 2 | **What do you sell?** 12 large tiles with emoji icons (Fashion, Beauty, Home, Food and drinks, Health, Jewellery, Kids, Pets, Electronics, Sports, Books and gifts, Other). One tap selects. Helper: "We use this to show your buyers offers they will like, and to hide shops that sell the same things as you." | Continue | 15 s |
| 3 | **What do you want to do?** Two big checkbox cards, both checked by default: "Show offers on my Thank You page. You earn ₹5 every time a buyer claims one." and "Publish my offers on other shops. You pay only when a buyer uses your code." At least one must stay checked (inline message if both unchecked). | Continue | 20 s |
| 4 | **Add the banner to your Thank You page.** (Skipped if Show offers is off.) A picture of the checkout editor with numbered callouts (1 Thank you page is already open, 2 click "Add app block", 3 pick "Shoperks Perks Banner", 4 Save). Big button "Open the editor" (deep link, new tab). Status pill below updates live: "Waiting for you to add it" (grey) then "We can see your banner. Nice!" (green). One line explains the Thank You page: "This is the page buyers see right after they pay." | Open the editor, then Continue once green (Continue is enabled after 1st click even if not green, with "Check later" so nobody is trapped) | 60 to 90 s |
| 5 | **This is what buyers will see.** Phone-sized preview of the Thank You page with our banner, and the rewards page with 3 sample partner offers. If Publish offers is on, a second tab "Your offer on other shops" shows a sample of their own offer card. | Looks good | 15 s |
| Done | **You're all set.** Checklist with ticks (Store type, Banner, Preview). Next step card: "Create your first offer (1 minute)" if publishing; otherwise "Place a test order to see it work". | Go to Home (or Create my first offer) | 10 s |

Estimated total: **2 min 10 s to 2 min 40 s.** Only step 4 leaves our app.

Deep link for step 4 **[verify against current Shopify docs before build]**:
`https://admin.shopify.com/store/{store}/settings/checkout/editor?page=thank-you&context=apps`
Opens the checkout editor on the Thank You page with the Apps panel open. Fallback if the link fails: the static 5-step list from v1 `app.html`.

### 3.1 The 15-year-old test (walkthrough)

Persona: Riya, 15, helps her aunt run "Pahadi Threads" (hand-knit scarves) on Shopify. She has never opened Settings. She is on her phone.

1. **Install.** Shopify shows the permissions screen. Before install, our listing says in one line why each permission is needed. She taps Install. *Pass if: no question asked she cannot answer.*
2. **Welcome.** She reads one sentence and three bullets. "Gift from other shops" makes sense without knowing "post-purchase". Taps Let's start. *Risk: the word "offers" alone is vague; fixed by "gift" metaphor.*
3. **What do you sell.** Taps Fashion. Done. *Pass.*
4. **What do you want to do.** Both are pre-ticked; the ₹5 per claim line makes the value obvious. Continue. *Risk: she does not know "Thank You page". Fixed with inline "(the page buyers see after paying)".*
5. **Add the banner.** Taps "Open the editor". The editor opens on the right page with the Apps panel. She matches the screenshot callouts, taps Shoperks Perks Banner, then Save. Returns to our tab; the pill is already green. *Biggest risk of the whole flow: forgetting to tap Save. Mitigation: callout 4 is red and says "Don't forget Save (top right)"; the status pill only goes green after Save, and if she comes back without it we say "Almost! Tap Save in the editor."* (Note: the preview ping fires when the editor renders the block; it may fire before Save. Engineering must confirm whether an unsaved draft renders the block. If it does, the copy for the green state must say "We can see it. Make sure you tapped Save.")
6. **Preview.** She sees the banner and the rewards page. Looks good.
7. **Done.** Taps Create my first offer. Form already has 10% off, 30 days, 200 coupons, ₹2,000 budget. She changes 10 to 15, taps Publish. *Pass if: no field she must understand to publish. Every field has a default.*
8. **Edit later.** A week later her aunt asks her to pause the offer. Home, My offers, toggle "Pause". Toast "Offer paused. Undo". *Pass: 3 taps.*

Words that failed the test and were replaced: host, advertiser, redemption (now "used"), allocation, CAC, checkout extensibility, app block (now "the Shoperks banner" with "app block" in small text only inside the editor instructions, because that is what Shopify's button says).

---

## 4. Screen-by-screen spec

Notation: **P** = primary action. Copy in quotes is final copy unless marked draft.

### 4.1 Home

- **Purpose:** "Is it working, and what did I get?"
- **Components:** setup card (only until onboarding done) or banner health card; view switch (only if both roles) "On my store" / "My offers on other stores"; date range select (Last 7 days default, 30 days, 90 days, This month); 6 metric tiles; one trend chart (claims per day, bars) with a text summary for screen readers; "Top partner offers" (host) or "Top offers" (advertiser) list of 3.
- **Metric tiles** (same for both views, only the money tile changes):
  - "Saw the banner" (impressions; advertiser view: "Saw your offer")
  - "Clicked"
  - "Claimed a coupon"
  - "Used the coupon" (verified redemptions)
  - "Claim rate" (claims / people who saw it). Tooltip: "Out of 100 buyers who saw it, how many claimed."
  - Host: "You earned". Advertiser: "You spent".
  Each tile: big number, small change vs previous period ("Up 12%" with arrow icon and text, never color alone), sparkline.
- **P:** If setup unfinished: "Finish setup". Else if publishing on: "Create offer". Else: "See earnings".
- **States:** First run: "Your numbers will show here after your first order with the banner. Tip: place a test order." Loading: tile skeletons. Empty period: tiles show 0 and "No activity in this period. Try a longer date range." Error: banner "We couldn't load your numbers. Try again." with last cached values. Banner missing (A8): warning banner "We haven't seen your banner for 24 hours, but you had orders. It may have been removed. Add it back."

### 4.2 Offers on my store (host)

- **Purpose:** control which partner offers your buyers see.
- **Components:**
  1. Master switch card: "Show partner offers to my buyers" toggle with status badge (On / Off). Off state text: "Your banner is hidden. Buyers see your normal Thank You page."
  2. "Hide these kinds of shops" (category checkboxes, chips on mobile).
  3. "Shops like yours" card: "Shops that sell the same things as you are hidden, so you never send buyers to a competitor." Toggle "Allow them anyway (they will show last)".
  4. "Partner shops" list: logo letter, name, category, offer summary, status (Allowed / Blocked / Waiting for your OK), Allow/Block buttons. Toggle at top "Let me OK new shops first". Search box when more than 10 shops.
  5. Live preview (right column desktop, below on mobile): rewards page mock that updates as settings change.
- **P:** "Save" in a contextual save bar that appears only when something changed (Polaris pattern; Discard is secondary). Toggling the master switch saves immediately with Undo toast, because it is the most urgent control.
- **States:** First run (Show offers role off): "Turn on Show offers to earn ₹5 each time a buyer claims a partner gift." P "Turn on". Empty list: "No partner shops yet in your area. We'll add them as they join." Error saving: inline banner, unsaved changes kept.

### 4.3 My offers (advertiser): list

- **Purpose:** see and control offers you publish.
- **Components:** filter tabs (All, Live, Paused, Ended); table on desktop (Offer, Status, Claimed, Used, Spent of budget with progress bar, Pause/Resume toggle); stacked cards on mobile.
- **Status badges:** Live (green), Scheduled (blue), Paused (grey), Budget used up (orange), Coupons used up (orange), Ended (grey), Draft (grey outline), Making codes (blue, with spinner, while codes are generated, A6).
- **P:** "Create offer".
- **Interactions:** Pause/Resume is optimistic: badge flips instantly, toast "Offer paused. Undo"; on server failure the badge flips back and an inline error appears on that row.
- **States:** First run (role off): "Turn on Publish offers to show your deals to buyers on other shops. You pay only when someone uses your code." P "Turn on". Empty (role on, no offers): "No offers yet. Most shops start with 10% off." P "Create my first offer". Loading: 3 row skeletons.

### 4.4 Create / edit offer

- **Purpose:** publish a deal in under a minute. Every field has a sensible default.
- **Form sections:**
  1. "What's the deal?" Discount type (radio: "Percent off" default, "Amount off", "Free shipping"); Value (10%); Title (auto-filled "15% off at Pahadi Threads", editable, max 40 characters, counter).
  2. "Who can use it?" Minimum order (default "No minimum"; option "Only orders over ₹ ___").
  3. "When?" Starts (today), Ends (today + 30 days). Helper: "Codes stop working after this date."
  4. "Limits." Total coupons (default 200, helper "When all are claimed, the offer stops showing"); Budget (default ₹2,000, helper "You pay 10% of each order that uses your code [A2]. We stop showing the offer when the budget is used up."); computed line "About 40 buyers at an average order of ₹500."
  5. "Codes" (read-only info card): "We make a unique code for every buyer, like PAHADI-7K2Q. They work only once and only on your store. You don't need to type anything." [A6]
- **Live preview:** offer card exactly as it appears in the rewards page, updates while typing.
- **P:** "Publish offer" (create) / "Save changes" (edit). Secondary: "Save as draft". Edit page also has "Pause offer" and a destructive "End offer" (confirmation modal: "End this offer? Codes already claimed will keep working until {end date}.").
- **Validation:** inline, on blur, in plain words ("Enter a number between 1 and 90"). Submit scrolls to first error and focuses it. Budget too low: warning, not error.
- **States:** Saving: button shows spinner, form stays editable. Making codes: success toast "Offer published. Making codes now (about a minute)". Error: banner at top, values kept.

### 4.5 Earnings

- **Purpose:** "How much did I earn, and when do I get it?"
- **Components:** 3 summary tiles ("Earned this month", "Ready to pay out", "Paid to you so far"); one-line explainer "You earn ₹5 every time a buyer claims a partner gift from your Thank You page." [A2]; netting card if both roles [A4]; payouts table (Date, Amount, Status: Paid / On the way / Scheduled / Failed / Held); payout details card (masked: "Bank account ending 4821, IFSC HDFC0001234").
- **Payout details form** (modal sheet, full screen on mobile): Payout method (Bank transfer / UPI), Account holder name, Account number (twice), IFSC (with example "like HDFC0001234"), or UPI ID, PAN, GSTIN (optional). Save shows "We'll send ₹1 to check your account." [A5]
- **P:** "Add payout details" (if missing) else "Edit payout details".
- **States:** First run: "You'll see earnings here after buyers claim gifts." Missing details + balance over ₹500: warning banner "Add payout details so we can pay you ₹{amount}." Failed payout: critical banner with reason and "Fix payout details".

### 4.6 Billing

- **Purpose:** "What will I pay, and can I control it?"
- **Components:** Plan card ("Free launch plan. No monthly fee." [A3]); "This month so far" card: verified uses x cost = amount, minus earnings credit [A4], "Shopify will charge you" total; spending limit with progress bar ("₹3,100 of ₹10,000 limit used"); explainer "You only pay when a buyer uses your code and Shopify confirms the order. Claimed but unused codes are free."; bill history table (Month, Uses, Amount, Status, link "View in Shopify").
- **P:** "Change spending limit" (opens Shopify's own approval screen). If no limit approved yet and publishing is on: "Approve spending limit" with banner "Your offers start showing after you approve a spending limit in Shopify."
- **States:** Publishing off: "No charges. You only pay if you publish offers." Near limit (80%): warning banner "You've used 80% of your limit. Offers pause at 100%." Error: banner, last bill kept.

### 4.7 Settings

Cards: "Your store" (category, change it); "What you use Shoperks for" (two toggles, same wording as onboarding step 3); "Banner text" (current title, text, button label shown read-only with "Edit in the checkout editor" link [A9], plus banner status pill and "Check again"); "Restart setup guide"; links to What we share and Help.
- **P:** none at page level except contextual save bar when toggles change.

### 4.8 What we share (Settings > What we share, also footer link)

Plain-language page, no legal words. Sections:
- "The short version": "No customer details leave your store unless the buyer says yes."
- "What the banner sends": order number, order total and currency, your store address, and the discount code used. No name, email, phone or address.
- "When a buyer claims a gift": they type their email and tick a box to agree. Only then do we keep the email, so we can give them their code.
- "What partner shops get": a count of claims and uses. They do not get your buyers' emails.
- "How long we keep it": claim emails are deleted automatically after 12 months.
- "If a buyer asks for their data": Shopify tells us, and we answer or delete within 30 days automatically.
- Links: full privacy policy, contact.
- **P:** "Read the full privacy policy". Secondary: "Download this page (PDF)".

### 4.9 Help (Settings > Help, also "Need help?" everywhere)

Search-free short FAQ (6 questions, accordions), "Watch the 2-minute setup video", "Email us: shoperks.tech@gmail.com (we reply within 1 working day)", "Book a 10-minute setup call". Context-aware: the "Need help?" link opens Help scrolled to the topic of the current page.
- **P:** "Email us".

---

## 5. Performance budget

Aligned with Built for Shopify (BFS) admin performance criteria: at the 75th percentile, **LCP 2.5 s or less, CLS 0.1 or less, INP 200 ms or less**, measured by Shopify's web vitals collection in the admin. We set tighter internal targets so we pass with margin.

| Metric | Internal target (p75) | BFS limit |
|---|---|---|
| LCP (first meaningful paint of page content) | 1.5 s | 2.5 s |
| CLS | 0.02 | 0.1 |
| INP | 100 ms | 200 ms |
| Time to skeleton visible | 400 ms | n/a |
| API (edge function) p95 | 300 ms (analytics from cached aggregates: 150 ms) | n/a |
| Our JS per route (gzip), excluding App Bridge and Polaris from Shopify CDN | 50 KB initial, 120 KB total | n/a |
| Our CSS (gzip) | 10 KB | n/a |
| Requests before first content | 3 or fewer (HTML, app JS, one data call) | n/a |

Techniques:
1. **Static shell.** Prebuilt HTML for each route served from CDN; App Bridge and Polaris web components loaded from Shopify's CDN (cached across apps, `<script src="https://cdn.shopify.com/shopifycloud/app-bridge.js">` and Polaris web components). No client-side framework needed for most pages; if one is used, Preact (3 KB).
2. **Skeletons with exact dimensions** (prevents CLS). Reserved height for banners that may appear.
3. **One data call per page**, started in parallel with JS parse (`<link rel="preload">` or inline fetch at top of body), authenticated with the App Bridge session token.
4. **Cached aggregates for analytics.** A `t_daily_stats` table (shop, role, date, impressions, clicks, claims, redemptions, money) updated by a trigger or 5-minute cron from `t_event_log`. Home reads 90 rows at most. Never scan raw events on page load.
5. **Stale-while-revalidate.** Last response cached in `sessionStorage`; render instantly, refresh in background, show "Updated just now".
6. **Optimistic updates** for toggles (pause offer, block shop, master switch) with rollback on failure.
7. **Code split** create/edit form and payout form; prefetch on hover/focus of the button.
8. **No web fonts.** System font stack only. Icons as inline SVG sprites.
9. **Charts:** hand-rolled SVG (no chart library), under 3 KB.
10. **Budget enforced in CI:** Lighthouse CI on a throttled mobile profile, bundle size check fails the build over budget.

---

## 6. Accessibility checklist (WCAG 2.1 AA)

- [ ] Text contrast 4.5:1 or more (body #303030 on #FFFFFF = 12.6:1; subdued #616161 on #FFFFFF = 6.2:1, on #F1F1F1 = 5.4:1). Large text and UI component borders 3:1 or more.
- [ ] Status is never color only: every badge has a word, every trend has "Up"/"Down" text plus an arrow.
- [ ] Every input has a visible `<label>`; helper text linked with `aria-describedby`; errors linked and announced (`role="alert"` on the summary, `aria-invalid` on fields).
- [ ] Full keyboard path through onboarding and every form; visible focus ring (2 px #005BD3, offset 2 px); no keyboard traps; modals trap focus while open and return it on close; Esc closes modals.
- [ ] Logical heading order (one h1 per page, h2 per card).
- [ ] Toggles are `<button role="switch" aria-checked>` with visible on/off text.
- [ ] Charts have a text summary ("Claims went up from 12 to 31 this week") and an accessible data table toggle.
- [ ] Touch targets at least 44 x 44 px on mobile.
- [ ] Respects `prefers-reduced-motion` (no skeleton shimmer, no slide-ins).
- [ ] Toasts use `aria-live="polite"`; critical banners `role="alert"`.
- [ ] Page works at 200% zoom and 320 px width without horizontal scroll (tables reflow to cards).
- [ ] Language attribute set; copy at reading age around 12 (short sentences, common words).
- [ ] Status pill in onboarding step 4 announces changes (`aria-live="polite"`).

---

## 7. Mobile (Shopify mobile app)

- Nav comes from `s-app-nav`; in the mobile app it appears in the app's menu, so pages must not rely on our own sidebar.
- Single column under 768 px. Preview panels move below the form. Primary action becomes a sticky full-width button at the bottom of the screen.
- Tables reflow to stacked cards (label: value rows).
- Date range and filters become a native `<select>` (fast, accessible).
- Onboarding step 4 on mobile: the checkout editor is desktop-first. Copy: "Easier on a computer. You can also do it now on your phone." plus "Email me this link" so they can finish on desktop. Status check still works when they come back.
- Modals become full-screen sheets.

---

## 8. Copy strings (canonical)

Tone: friendly, short, second person, no exclamation overload (max one per screen), no jargon, no em dashes.

### Global
- app.tagline: "Thank-you gifts that grow every shop."
- nav.home: "Home"
- nav.hostOffers: "Offers on my store"
- nav.myOffers: "My offers"
- nav.earnings: "Earnings"
- nav.billing: "Billing"
- nav.settings: "Settings"
- link.help: "Need help?"
- link.privacy: "What we share"
- toast.saved: "Saved"
- toast.undo: "Undo"
- error.generic: "Something went wrong on our side. Your changes are safe. Try again."
- error.offline: "You seem to be offline. We'll keep your changes until you're back."
- loading.slow: "Still loading. Your internet may be slow."
- savebar.message: "Unsaved changes"
- savebar.save: "Save"
- savebar.discard: "Discard"

### Onboarding
- ob.progress: "Step {n} of 5"
- ob.welcome.title: "Welcome to Shoperks"
- ob.welcome.body: "Shoperks shows your buyers a thank-you gift from other shops, and shows your offers to their buyers."
- ob.welcome.b1: "Earn money every time a buyer claims a gift"
- ob.welcome.b2: "Get new customers, and pay only when they buy"
- ob.welcome.b3: "Takes about 2 minutes. No code."
- ob.welcome.cta: "Let's start"
- ob.category.title: "What do you sell?"
- ob.category.help: "We use this to show your buyers offers they'll like, and to hide shops that sell the same things as you."
- ob.roles.title: "What do you want to do?"
- ob.roles.show: "Show offers on my Thank You page"
- ob.roles.show.help: "The Thank You page is what buyers see right after they pay. You earn ₹5 every time a buyer claims a gift."
- ob.roles.publish: "Publish my offers on other shops"
- ob.roles.publish.help: "Your offer shows to buyers on other shops. You pay only when someone uses your code."
- ob.roles.none: "Pick at least one so Shoperks can do something for you."
- ob.banner.title: "Add the banner to your Thank You page"
- ob.banner.body: "We'll open Shopify's editor on the right page. Follow the 4 steps in the picture."
- ob.banner.step1: "The Thank you page is already open"
- ob.banner.step2: "Click Add app block"
- ob.banner.step3: "Pick Shoperks Perks Banner"
- ob.banner.step4: "Don't forget Save (top right)"
- ob.banner.cta: "Open the editor"
- ob.banner.status.waiting: "Waiting for you to add it"
- ob.banner.status.checking: "Checking..."
- ob.banner.status.live: "We can see your banner. Nice!"
- ob.banner.stuck.title: "Didn't work?"
- ob.banner.stuck.video: "Show me a 40-second video"
- ob.banner.stuck.again: "Check again"
- ob.banner.stuck.human: "Get a person to help"
- ob.banner.later: "I'll do this later"
- ob.banner.mobile: "Easier on a computer. You can also do it now on your phone."
- ob.preview.title: "This is what buyers will see"
- ob.preview.tab1: "On your Thank You page"
- ob.preview.tab2: "Your offer on other shops"
- ob.preview.cta: "Looks good"
- ob.done.title: "You're all set"
- ob.done.next.publish: "Create your first offer (1 minute)"
- ob.done.next.test: "Place a test order to see it work"
- ob.done.cta: "Go to Home"

### Home
- home.title: "Home"
- home.switch.store: "On my store"
- home.switch.offers: "My offers on other shops"
- home.metric.seen: "Saw the banner" / "Saw your offer"
- home.metric.clicked: "Clicked"
- home.metric.claimed: "Claimed a coupon"
- home.metric.used: "Used the coupon"
- home.metric.rate: "Claim rate"
- home.metric.rate.help: "Out of 100 buyers who saw it, how many claimed."
- home.metric.earned: "You earned"
- home.metric.spent: "You spent"
- home.health.live: "Banner is live on your Thank You page"
- home.health.waiting: "Banner added. Waiting for your first order."
- home.health.missing: "We haven't seen your banner for 24 hours, but you had orders. It may have been removed."
- home.health.fix: "Add it back (1 minute)"
- home.empty: "Your numbers will show here after your first order with the banner."
- home.setup: "Finish setup ({n} steps left)"

### Offers on my store
- host.title: "Offers on my store"
- host.master: "Show partner offers to my buyers"
- host.master.off: "Your banner is hidden. Buyers see your normal Thank You page."
- host.categories.title: "Hide these kinds of shops"
- host.similar.title: "Shops like yours"
- host.similar.body: "Shops that sell the same things as you are hidden, so you never send buyers to a competitor."
- host.similar.toggle: "Allow them anyway (they will show last)"
- host.brands.title: "Partner shops"
- host.brands.review: "Let me OK new shops first"
- host.brand.allow: "Allow"
- host.brand.block: "Block"
- host.brand.blocked.toast: "{brand} blocked. Undo"
- host.off.cta: "Turn on Show offers"

### My offers
- offers.title: "My offers"
- offers.create: "Create offer"
- offers.empty: "No offers yet. Most shops start with 10% off."
- offers.status.live / scheduled / paused / budget / sold / ended / draft / codes: "Live" / "Scheduled" / "Paused" / "Budget used up" / "Coupons used up" / "Ended" / "Draft" / "Making codes"
- offers.paused.toast: "Offer paused"
- offers.resumed.toast: "Offer is live again"
- form.deal.title: "What's the deal?"
- form.type.percent / amount / shipping: "Percent off" / "Amount off" / "Free shipping"
- form.who.title: "Who can use it?"
- form.min.none: "No minimum"
- form.min.some: "Only orders over"
- form.when.title: "When?"
- form.end.help: "Codes stop working after this date."
- form.limits.title: "Limits"
- form.cap.help: "When all coupons are claimed, the offer stops showing."
- form.budget.help: "You pay 10% of each order that uses your code. We stop showing the offer when the budget is used up."
- form.codes.title: "Codes"
- form.codes.body: "We make a unique code for every buyer, like PAHADI-7K2Q. Each works only once and only on your store. You don't need to type anything."
- form.publish: "Publish offer"
- form.save: "Save changes"
- form.draft: "Save as draft"
- form.end.confirm: "End this offer? Codes already claimed keep working until {date}."
- form.published.toast: "Offer published. Making codes now (about a minute)."

### Earnings
- earn.title: "Earnings"
- earn.explain: "You earn ₹5 every time a buyer claims a partner gift from your Thank You page."
- earn.month / ready / paid: "Earned this month" / "Ready to pay out" / "Paid to you so far"
- earn.netting: "Used to pay your Shoperks bill"
- earn.status.paid / onway / scheduled / failed / held: "Paid" / "On the way" / "Scheduled" / "Failed" / "On hold"
- earn.add: "Add payout details"
- earn.edit: "Edit payout details"
- earn.missing: "Add payout details so we can pay you {amount}."
- earn.verify: "We'll send ₹1 to check your account."

### Billing
- bill.title: "Billing"
- bill.plan: "Free launch plan. No monthly fee."
- bill.explain: "You only pay when a buyer uses your code and Shopify confirms the order. Claimed but unused codes are free."
- bill.limit: "{used} of {limit} limit used"
- bill.limit.cta: "Change spending limit"
- bill.limit.approve: "Approve spending limit"
- bill.limit.needed: "Your offers start showing after you approve a spending limit in Shopify."
- bill.limit.near: "You've used 80% of your limit. Offers pause at 100%."
- bill.none: "No charges. You only pay if you publish offers."

### What we share
- privacy.title: "What we share"
- privacy.short: "No customer details leave your store unless the buyer says yes."
- privacy.banner: "The banner sends the order number, order total, currency, your store address and any discount code used. No name, email, phone or address."
- privacy.claim: "When a buyer claims a gift, they type their email and tick a box to agree. Only then do we keep it, so we can give them their code."
- privacy.partners: "Partner shops see how many coupons were claimed and used. They don't get your buyers' emails."
- privacy.retention: "Claim emails are deleted automatically after 12 months."
- privacy.requests: "If a buyer asks for their data, Shopify tells us and we answer or delete it automatically within 30 days."
- privacy.cta: "Read the full privacy policy"

---

## 9. Open questions for SCOPE / engineering

1. Pricing model (A2, A3): fixed fee or % per redemption for advertisers; host payout per claim amount; does netting (A4) happen?
2. Preview-ping status check (A8): requires extension change; confirm editor renders block before Save.
3. Payout rails and KYC (A5): who pays out (Razorpay X? manual?), tax forms.
4. Discount code creation (A6): scope `write_discounts` on install for all, or requested only when Publish offers is turned on (optional scopes keep the install screen simpler for show-only merchants; recommended).
5. Category taxonomy: 12 tiles proposed; must match backend category list used for "shops like yours" matching.
6. Brand approval model (A10): default allow vs default review.
7. Banner text editing location (A9).
