// Legal texts the admin shows word for word. The learning consent checkbox shows exactly the canonical text of
// docs/v2/compliance/texts/advertiser_learning_consent@<version>.txt; a unit test (supabase/tests/unit/advertiser.test.ts)
// checks its SHA-256 against docs/v2/compliance/legal-docs.lock.json. The SPA sends this version with the consent;
// if the server's current version differs, the checkbox is not offered (we never show words we cannot name).
import type { LegalDoc, LegalDocName } from '../api/advertiser/types';

export const LEARNING_CONSENT = { version: '2026-12-01', text: "Use my own offers' results to show my offers better. Shoperks uses only my store's results for this, never other stores' data, and never shares my results with other brands. I can turn this off any time in Settings." };

export function currentDoc(docs: LegalDoc[] | null, name: LegalDocName): LegalDoc | null {
  return docs?.find((d) => d.doc === name) ?? null;
}

/** The learning checkbox can be shown only when the server's current version is the one whose words we ship. */
export function learningShowable(docs: LegalDoc[] | null): boolean {
  return currentDoc(docs, 'advertiser_learning_consent')?.version === LEARNING_CONSENT.version;
}
