// Settings card for advertiser learning consent (SCOPE_U2 6.1): shows the state and a switch. Turning it off
// revokes at once (the next /offers uses the neutral term). Turning it on is offered only when the server's current
// version is the one whose exact words this app shows (lib/legal.ts).
import { useEffect, useState } from 'preact/hooks';
import { advApi } from '../api/advertiser';
import type { LegalDoc, LegalState } from '../api/advertiser/types';
import { LEARNING_CONSENT, learningShowable } from '../lib/legal';
import { toast } from '../store';
import { Card, Skel, Switch } from './kit';

export function LearningCard() {
  const [state, setState] = useState<LegalState | null>(null);
  const [docs, setDocs] = useState<LegalDoc[] | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    Promise.all([advApi.state(), advApi.legalCurrent()]).then(([s, d]) => {
      setState(s.learning);
      setDocs(d);
    }, () => {});
  }, []);

  const change = async (on: boolean) => {
    setBusy(true);
    try {
      const r = await advApi.setLearning(on, on ? LEARNING_CONSENT.version : undefined);
      setState(r.learning);
      toast(on ? 'Turned on. Your own results now help show your offers.' : 'Turned off. We rank your offers without your results from now on.');
    } catch {
      toast("We couldn't save that. Try again.", { error: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Use my results" id="learning">
      {!state || !docs ? (
        <Skel h={40} />
      ) : !state.active && !learningShowable(docs) ? (
        <p class="help">This choice is not available right now.</p>
      ) : (
        <>
          <Switch
            id="learning-switch"
            checked={state.active}
            disabled={busy}
            onChange={change}
            label={LEARNING_CONSENT.text}
            help={state.active && state.acceptedAt ? `On since ${new Date(state.acceptedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}.` : 'Off. We rank your offers without your results.'}
          />
          {/* WP20: what exactly is used (docs/v2/TARGETING.md section 7). */}
          <details class="mt">
            <summary>What we use</summary>
            <p class="help">
              Only one number per offer: how many of its claimed coupons were used on your store in the last 90 days, counted gently so a new offer
              is not held back. Nothing from other stores, no model, nothing shared with other brands. Turning this off applies to the very next buyer.
            </p>
          </details>
        </>
      )}
    </Card>
  );
}
