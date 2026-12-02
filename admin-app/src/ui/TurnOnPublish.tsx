// "Publish offers" turn-on flow (SCOPE_U2 3.3, 6.1): Advertiser Terms (required) and learning consent (separate,
// unticked, optional), then the optional write_discounts permission. Also exports the permission banner.
import { useEffect, useState } from 'preact/hooks';
import { advApi } from '../api/advertiser';
import type { LegalDoc } from '../api/advertiser/types';
import { LEARNING_CONSENT, currentDoc, learningShowable } from '../lib/legal';
import { requestDiscountScope } from '../lib/scopes';
import { toast } from '../store';
import { Banner, Button, Card, ExtLink, Skel } from './kit';

/** Asks Shopify for write_discounts, then re-reads what was granted. Returns true when granted. */
export async function allowDiscountCodes(): Promise<boolean> {
  const r = await requestDiscountScope();
  if (r === 'unavailable') {
    toast('Open Shoperks from your Shopify admin to allow this.', { error: true });
    return false;
  }
  if (r === 'declined') {
    toast('Shopify did not give the permission. You can try again any time.', { error: true });
    return false;
  }
  try {
    const s = await advApi.refreshScopes();
    if (s.missing.length) throw new Error('missing');
    toast('Discount codes allowed');
    return true;
  } catch {
    toast('We could not confirm the permission yet. Try again in a minute.', { error: true });
    return false;
  }
}

export function ScopeBanner(props: { onGranted: () => void }) {
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    const ok = await allowDiscountCodes();
    setBusy(false);
    if (ok) props.onGranted();
  };
  return (
    <Banner
      tone="warning"
      title="Allow discount codes"
      action={
        <Button variant="primary" loading={busy} onClick={go}>
          Allow discount codes
        </Button>
      }
    >
      Shoperks needs your OK to create single-use codes on your store. Your offers can't show until then.
    </Banner>
  );
}

export function TurnOnPublish(props: { onDone: (needsBrand: boolean) => void }) {
  const [docs, setDocs] = useState<LegalDoc[] | null>(null);
  const [loadErr, setLoadErr] = useState(false);
  const [terms, setTerms] = useState(false);
  const [learning, setLearning] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [scopeStep, setScopeStep] = useState(false);
  const [allowing, setAllowing] = useState(false);

  const load = () => {
    setLoadErr(false);
    advApi.legalCurrent().then(setDocs, () => setLoadErr(true));
  };
  useEffect(load, []);

  const termsDoc = currentDoc(docs, 'advertiser_terms');
  const showLearning = learningShowable(docs);

  const submit = async () => {
    if (!termsDoc) return;
    if (!terms) {
      setErr('Tick the box to accept the Advertiser Terms.');
      document.getElementById('acc-terms')?.focus();
      return;
    }
    setErr(null);
    setBusy(true);
    try {
      const r = await advApi.enable({
        acceptTerms: { version: termsDoc.version },
        learningConsent: showLearning && learning ? { version: LEARNING_CONSENT.version } : null,
      });
      if (r.needsScopes?.length) setScopeStep(true);
      else props.onDone(true);
    } catch {
      setErr('Something went wrong on our side. Nothing was turned on. Try again.');
    } finally {
      setBusy(false);
    }
  };

  if (scopeStep) {
    return (
      <Card title="One more step: allow discount codes" id="scope-step">
        <p>Shopify will ask you to let Shoperks create discount codes on your store. We only create the codes for your Shoperks offers.</p>
        <div class="row-wrap mt">
          <Button
            variant="primary"
            loading={allowing}
            onClick={async () => {
              setAllowing(true);
              const ok = await allowDiscountCodes();
              setAllowing(false);
              if (ok) props.onDone(true);
            }}
          >
            Allow discount codes
          </Button>
          <Button onClick={() => props.onDone(true)} disabled={allowing}>
            Not now
          </Button>
        </div>
      </Card>
    );
  }

  return (
    <Card title="Publish your offers on other shops" id="turn-on">
      <p>Your offer shows to buyers on other shops right after they pay. Publishing offers is free in this version of Shoperks.</p>
      <ul class="bullets mt">
        <li>We make a unique code for every buyer. Each works once, only on your store.</li>
        <li>Shoperks checks your first offer, and the wording of new offers, before buyers see them.</li>
        <li>You can pause or end an offer any time.</li>
      </ul>
      {loadErr ? (
        <Banner tone="critical" title="We couldn't load the terms" action={<Button onClick={load}>Try again</Button>} />
      ) : !docs ? (
        <div class="mt" aria-hidden="true">
          <Skel w="70%" h={18} />
          <Skel w="90%" h={18} class="mt" />
        </div>
      ) : !termsDoc ? (
        <Banner tone="info" title="Publish offers is not open yet">
          We are finishing the Advertiser Terms. You can turn this on as soon as they are published.
        </Banner>
      ) : (
        <div class="consents mt">
          <label class="checkline" for="acc-terms">
            <input id="acc-terms" type="checkbox" checked={terms} onChange={(e) => setTerms((e.target as HTMLInputElement).checked)} aria-describedby={err ? 'acc-err' : undefined} />
            <span>I accept the Shoperks Advertiser Terms</span>
          </label>
          <p class="help indent">
            <ExtLink href={termsDoc.url}>Read the Advertiser Terms</ExtLink>
          </p>
          {showLearning && (
            <>
              <label class="checkline mt" for="acc-learning">
                <input id="acc-learning" type="checkbox" checked={learning} onChange={(e) => setLearning((e.target as HTMLInputElement).checked)} />
                <span>{LEARNING_CONSENT.text}</span>
              </label>
              <p class="help indent">Optional. You can leave this unticked.</p>
            </>
          )}
          {err && (
            <p class="err mt" id="acc-err" role="alert">
              {err}
            </p>
          )}
          <p class="mt">
            <Button variant="primary" loading={busy} onClick={submit}>
              Turn on Publish offers
            </Button>
          </p>
        </div>
      )}
    </Card>
  );
}
