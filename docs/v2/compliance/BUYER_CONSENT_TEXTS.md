# Buyer consent texts, Update 2 (WP23 for WP18 and WP19)

Status: DRAFT for legal review (LEGAL_REVIEW.md items L2 and D1 to D4). Nothing is published.
Canonical words: `texts/buyer_*@<version>.txt`. Hashes: `legal-docs.lock.json`, produced by `node scripts/consent-hash.mjs`.
If a word changes, add a new version file; never edit a version that is live.

## 1. The two checkboxes on the claim form

| # | doc (t_legal_doc) | version | SHA-256 of the canonical text | Default | Required |
|---|---|---|---|---|---|
| 1 | `buyer_claim_consent` | `2026-12-01` | `16054c946dd0730db200304b07a5e054efa2ea7f36a1cb285cd97333cd42da8f` | unticked | yes, the Claim button stays disabled until ticked |
| 2 | `buyer_reminder_consent` | `2026-12-01` | `6366cf1c2634087807a46136cfb958d408b50a51b491a19d2990aefc26e85d9c` | unticked | no |

Text 1 (exact):
> I agree that Shoperks may use my email to give me this coupon and to show it to me again if I come back, as explained in the Privacy Policy. Shoperks never sells my details and never shares my email with any store.

Text 2 (exact):
> Email me one reminder from Shoperks before this coupon expires. One email only. I can unsubscribe at any time.

### Display rules (WP18)
- Show the exact string. The words "Privacy Policy" in text 1 are a link to `https://www.shoperks.in/rewards-privacy.html` (opens in a new tab). The link is markup only; it does not change the hashed words.
- Two separate checkboxes, text 1 above text 2. Neither is pre-ticked. Ticking text 2 without text 1 does nothing (Claim stays disabled). Text 2 is never a condition for getting the coupon.
- Keep the constant in the portal next to its version, and add a unit test that `hashText(constant)` equals the hash above (import `hashText` from `scripts/consent-hash.mjs`), so the shown words and the stored version can never drift apart.
- `POST /claim` sends `consentVersion: "2026-12-01"` always, and `reminderVersion: "2026-12-01"` only when `reminder: true`. The server refuses unknown versions (`consent_version_unknown`, draft 017).
- No em dashes, no countdown timer, no extra marketing boxes.

### Change against SCOPE_U2 5.2
SCOPE_U2 5.2 text 1 said "I accept the Privacy Policy and Terms". There are no buyer terms on shoperks.in today (the U1 portal links only the privacy page), so a buyer cannot accept them. The draft names only the Privacy Policy. If the lawyer wants buyer terms (coupon rules, liability), draft them and publish a version 2026-12-01.1 of text 1 that names both. Text 2 adds "from Shoperks" so the buyer knows the sender is not the store.

## 2. Reminder email copy (WP19, not a consent text, not hashed)

Subject: `Your {brand} coupon expires on {date}`

Plain text body:
```
Hi,

Your {brand} coupon is still waiting for you.

{offer title}
Code: {CODE}
Use by {date in words} ({n} days left)

Shop at {brand}: {link}

You asked for one reminder when you claimed this coupon on the Shoperks rewards page. This is the only one.
Unsubscribe: {unsubscribe link}

Shoperks Rewards, SHOPERKS PRIVATE LIMITED, L-2, 179/A DDA Flats, LIG, Kalkaji, New Delhi 110019, India.
Questions or data requests: shoperks.tech@gmail.com
```
Rules: no host store name, no other offers, no images other than the brand logo (optional), headers `List-Unsubscribe` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`. Registered address filled 2026-12-11 (LEGAL_REVIEW D6); the live footer comes from `EMAIL_POSTAL_ADDRESS` plus the city line in `reminder_email.ts`.

## 3. Unsubscribe page (`unsubscribe.html`, not hashed)
- Heading: "Stop reminder emails"
- Button: "Unsubscribe"
- Done: "Done. Shoperks will not email this address again. You can still use any coupon you already have."
- Error or invalid link: same "Done" text (no oracle, matches the API's 200 always).

## 4. Withdrawal (DPDP Act section 6(4): withdrawing must be as easy as giving consent)
- Reminder consent: the unsubscribe link in the email, or email shoperks.tech@gmail.com.
- Claim consent: email shoperks.tech@gmail.com. We delete the email and the hash for that claim; the code is no longer shown again on return visits. A self-serve "Delete my email" link on the claim screen is recommended (LEGAL_REVIEW D3).

## 5. Not in Update 2
`buyer_personalisation_consent` (Update 3, flag `buyer_personalisation` off) has no published text, no version and no hash. It must not appear in the portal, the privacy policy or the listing until LEGAL_REVIEW L4 is closed.
