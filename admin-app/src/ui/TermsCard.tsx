// One-time Home card for the updated Shoperks Merchant Terms (docs/v2/compliance/HOST_TERMS_UPDATE.md):
// shown while the current host_terms version is not accepted. Until accepted everything works as before and
// reminder emails for buyers from this store are skipped.
import { useEffect, useState } from 'preact/hooks';
import { advApi } from '../api/advertiser';
import type { LegalDoc } from '../api/advertiser/types';
import { currentDoc } from '../lib/legal';
import { toast } from '../store';
import { Button, Card, ExtLink } from './kit';

export function TermsCard() {
  const [doc, setDoc] = useState<LegalDoc | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    advApi.legalCurrent().then((d) => {
      const h = currentDoc(d, 'host_terms');
      setDoc(h && !h.accepted ? h : null);
    }, () => {});
  }, []);

  if (!doc) return null;
  const accept = async () => {
    setBusy(true);
    try {
      await advApi.acceptHostTerms(doc.version);
      toast('Thanks. Terms accepted.');
      setDoc(null);
    } catch {
      toast("We couldn't save that. Try again.", { error: true });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="Updated terms" id="terms">
      <p>Shoperks has updated its Merchant Terms. They cover the data the app uses, your controls, and permission for one optional reminder email to buyers who ask for it (not switched on yet). Please read and accept them.</p>
      <div class="row-wrap mt">
        <ExtLink href={doc.url}>Read the terms</ExtLink>
        <Button variant="primary" loading={busy} onClick={accept}>
          Accept
        </Button>
      </div>
    </Card>
  );
}
