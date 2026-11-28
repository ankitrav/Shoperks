# Update 2 compliance package (WP23)

Docs only. Nothing here is published, deployed or applied. Plain English, no em dashes.

| File | What it is |
|---|---|
| `texts/host_terms@2026-12-01.md` | Shoperks Merchant Terms (doc `host_terms`), incl. the customer-contact clause (s.6). |
| `texts/advertiser_terms@2026-12-01.md` | Advertiser Terms (doc `advertiser_terms`), incl. lift test (s.5) and the learning consent clause (s.7). |
| `texts/advertiser_learning_consent@2026-12-01.txt` | Checkbox text for advertiser learning consent. |
| `texts/buyer_claim_consent@2026-12-01.txt`, `texts/buyer_reminder_consent@2026-12-01.txt` | Portal claim-form checkbox texts. |
| `legal-docs.json` | Source list: doc, version, file, public URL, grants. |
| `legal-docs.lock.json`, `t_legal_doc.sql` | Generated hashes and draft inserts for `t_legal_doc` (draft 014). |
| `HOST_TERMS_UPDATE.md` | What the Merchant Terms add and how they are accepted. |
| `BUYER_CONSENT_TEXTS.md` | Consent texts with versions and hashes, display rules, reminder email and unsubscribe copy. |
| `PRIVACY_DIFF.md`, `rewards-privacy.u2.html` | Privacy policy diff and full Update 2 draft (WP24 copies it to `portal-site/`). |
| `SCOPE_JUSTIFICATIONS.md` | `read_orders` and `write_discounts` texts. |
| `PCD_LEVEL1.md` | Protected customer data Level 1 answers. |
| `REVIEW_NOTES_U2.md` | Testing instructions for App Review (two stores, step by step). |
| `SCREENCAST_U2.md` | Timed screencast script. |
| `LISTING_DIFF_U2.md` | Listing copy diff (still free) and in-app strings to fix. |
| `LEGAL_REVIEW.md` | L1 to L5 plus DPDP and Shopify items, with sources. |

## Versions and hashes
```
node scripts/consent-hash.mjs          # recompute, write lock + SQL
node scripts/consent-hash.mjs --check  # CI: fails if stale, if a text has an em dash, or a published text changed
```
Canonical form and rules are in the script header. Code that shows a text must show the canonical string and may verify it with `hashText()` exported by the script.

Publishing order (WP24): legal review done, remove each "DRAFT" line, re-run the script, publish each text at its `url`, set `"published": true` for it in the lock (by hand, then `--check`), then run `t_legal_doc.sql`. After that, any change is a new version file.
