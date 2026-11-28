// Setup guide (SCOPE 9): 3 screens, one decision each, every screen can be skipped.
// 1 What do you sell?  2 Add the banner (polls /bootstrap every 5 s)  3 You're all set.
import { useEffect, useRef, useState } from 'preact/hooks';
import { api, mockEditorOpened } from '../api';
import { SUPPORT_EMAIL, editorUrl } from '../lib/format';
import { navigate } from '../lib/router';
import { catLabel, toast, useApp } from '../store';
import { BannerPreview } from '../ui/BannerPreview';
import { CategoryPicker } from '../ui/CategoryPicker';
import { AppLink, Banner, Button } from '../ui/kit';

const TOTAL = 3;
const STUCK_AFTER_MS = 90_000;

export function Onboarding() {
  const app = useApp();
  const { boot } = app;
  // Restarting the guide after finishing starts again at step 1.
  const [step, setStep] = useState<1 | 2 | 3>(boot.onboarding.step === 3 ? 1 : boot.onboarding.step);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    headingRef.current?.focus();
  }, [step]);

  return (
    <main class="onb" id="main">
      <div class="onb-top">
        <span>
          Step {step} of {TOTAL}
        </span>
        <AppLink to="/help">Need help?</AppLink>
      </div>
      <div class="progress" role="progressbar" aria-label="Setup progress" aria-valuemin={1} aria-valuemax={TOTAL} aria-valuenow={step}>
        <span style={{ width: `${(step / TOTAL) * 100}%` }} />
      </div>
      <div class="card onb-card">
        {step === 1 && <StepCategory headingRef={headingRef} onNext={() => setStep(2)} />}
        {step === 2 && <StepBanner headingRef={headingRef} onBack={() => setStep(1)} onNext={() => setStep(3)} />}
        {step === 3 && <StepDone headingRef={headingRef} onBack={() => setStep(2)} />}
      </div>
    </main>
  );
}

type StepProps = { headingRef: preact.RefObject<HTMLHeadingElement> };

function StepCategory(props: StepProps & { onNext: () => void }) {
  const app = useApp();
  const [value, setValue] = useState<string[]>(app.boot.shop.categories || []);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    app.loadCategories().catch(() => setErr("We couldn't load the list. Check your internet and try again."));
  }, []);

  const save = async (e?: Event) => {
    e?.preventDefault();
    if (!value.length) {
      setErr('Pick at least one so we know which shops to hide.');
      return;
    }
    setSaving(true);
    setErr(null);
    try {
      const r = await api.saveCategories(value);
      app.setBoot((b) => ({ ...b, shop: { ...b.shop, categories: value }, onboarding: { ...b.onboarding, step: Math.max(b.onboarding.step, r.step) as 1 | 2 | 3 } }));
      props.onNext();
    } catch {
      setErr('Something went wrong on our side. Your choice is safe here. Try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={save}>
      <p class="eyebrow">Welcome to Shoperks</p>
      <h1 id="cat-h" tabIndex={-1} ref={props.headingRef}>
        What do you sell?
      </h1>
      <p class="lead">
        Pick up to 3. We use this to show your buyers offers they'll like, and to hide shops that sell the same things as you.
        The banner stays hidden from buyers until you pick at least one.
      </p>
      {err && <Banner tone="critical">{err}</Banner>}
      <CategoryPicker categories={app.categories} value={value} onChange={setValue} labelledBy="cat-h" />
      <div class="onb-actions">
        <span />
        <div class="onb-actions-right">
          <button type="button" class="btn btn-plain" onClick={props.onNext}>
            Skip for now
          </button>
          <Button variant="primary" type="submit" loading={saving}>
            Continue
          </Button>
        </div>
      </div>
    </form>
  );
}

function StepBanner(props: StepProps & { onBack: () => void; onNext: () => void }) {
  const app = useApp();
  const { boot } = app;
  const seen = boot.onboarding.blockSeen;
  const [opened, setOpened] = useState(false);
  const [openedAt, setOpenedAt] = useState(0);
  const [stuck, setStuck] = useState(false);
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState(false);

  // Poll every 5 s until the editor preview ping is seen (SCOPE 9).
  useEffect(() => {
    if (seen) return;
    const t = setInterval(() => app.reloadBoot(), 5000);
    return () => clearInterval(t);
  }, [seen]);

  useEffect(() => {
    if (!openedAt || seen) return;
    const t = setTimeout(() => setStuck(true), STUCK_AFTER_MS);
    return () => clearTimeout(t);
  }, [openedAt, seen]);

  const open = () => {
    mockEditorOpened();
    setOpened(true);
    if (!openedAt) setOpenedAt(Date.now());
  };

  const checkNow = async () => {
    setChecking(true);
    await app.reloadBoot();
    setChecking(false);
  };

  const next = async () => {
    setSaving(true);
    setErr(false);
    try {
      await api.completeOnboarding();
      app.setBoot((b) => ({ ...b, onboarding: { ...b.onboarding, step: 3 } }));
      props.onNext();
    } catch {
      setErr(true);
    } finally {
      setSaving(false);
    }
  };

  const status = seen ? 'live' : checking ? 'checking' : 'waiting';
  const editorPrimary = !opened && !seen;

  return (
    <div>
      <h1 tabIndex={-1} ref={props.headingRef}>
        Add the banner to your Thank You page
      </h1>
      <p class="lead">
        The Thank You page is what buyers see right after they pay. We'll open Shopify's editor on the right page. Follow the 4 steps. It takes about a minute.
      </p>
      <p class="help only-mobile">Easier on a computer. You can also do it now on your phone.</p>

      <div class="editor-pic" aria-hidden="true">
        <div class="editor-bar">
          <span>Checkout editor</span>
          <span class="editor-save">
            <b class="num num-red">4</b> Save
          </span>
        </div>
        <div class="editor-body">
          <div class="editor-side">
            <p><b class="num">1</b> Thank you</p>
            <p class="blue"><b class="num">2</b> + Add app block</p>
            <p><b class="num">3</b> Shoperks Perks Banner</p>
          </div>
          <div class="editor-main">
            <BannerPreview />
          </div>
        </div>
      </div>

      <ol class="steps">
        <li><b class="num">1</b> The Thank you page is already open</li>
        <li><b class="num">2</b> Click <strong>Add app block</strong></li>
        <li><b class="num">3</b> Pick <strong>Shoperks Perks Banner</strong></li>
        <li><b class="num num-red">4</b> <strong>Don't forget Save (top right)</strong></li>
      </ol>

      <div class="row-wrap">
        <a
          href={editorUrl(boot.shop.domain)}
          target="_blank"
          rel="noopener noreferrer"
          class={'btn ' + (editorPrimary ? 'btn-primary' : 'btn-secondary')}
          onClick={open}
        >
          Open the editor<span class="sr-only"> (opens in a new tab)</span>
          <span aria-hidden="true"> ↗</span>
        </a>
        <span class={'pill pill-' + status} aria-live="polite" role="status">
          <span class="dot" aria-hidden="true" />
          {status === 'live'
            ? 'We can see your banner. Make sure you tapped Save.'
            : status === 'checking'
              ? 'Checking...'
              : 'Waiting for you to add it'}
        </span>
      </div>

      {(stuck || (opened && !seen)) && (
        <div class={'stuck' + (stuck ? '' : ' stuck-soft')}>
          <h2 class="h3">Didn't work?</h2>
          <p class="help">If you can't see Add app block, make sure the page picker at the top of the editor says Thank you.</p>
          <div class="row-wrap">
            <Button onClick={checkNow} loading={checking}>
              Check again
            </Button>
            <a class="link" href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('Help adding the Shoperks banner')}`}>
              Get a person to help
            </a>
          </div>
        </div>
      )}

      {err && <Banner tone="critical">Something went wrong on our side. Try again.</Banner>}

      <div class="onb-actions">
        <button type="button" class="btn btn-plain" onClick={props.onBack}>
          <span aria-hidden="true">← </span>Back
        </button>
        <div class="onb-actions-right">
          <button type="button" class="btn btn-plain" onClick={() => navigate('/')}>
            I'll do this later
          </button>
          {(opened || seen) && (
            <Button variant="primary" onClick={next} loading={saving}>
              Continue
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function StepDone(props: StepProps & { onBack: () => void }) {
  const { boot, categories } = useApp();
  const cats = boot.shop.categories || [];
  const seen = boot.onboarding.blockSeen;
  return (
    <div>
      <h1 tabIndex={-1} ref={props.headingRef}>
        {seen ? "You're all set" : 'Almost there'}
      </h1>
      <p class="lead">
        {seen
          ? 'Your buyers will see this on the Thank You page after they pay.'
          : "We haven't seen the banner yet. You can add it any time from Home."}
      </p>
      <ul class="checklist">
        <li class={cats.length ? 'done' : ''}>
          <span class="check" aria-hidden="true">{cats.length ? '✓' : '!'}</span>
          {cats.length ? `What you sell: ${cats.map((c) => catLabel(categories, c)).join(', ')}` : 'What you sell: not picked yet'}
        </li>
        <li class={seen ? 'done' : ''}>
          <span class="check" aria-hidden="true">{seen ? '✓' : '!'}</span>
          {seen ? 'Banner added' : 'Banner: not seen yet'}
        </li>
      </ul>
      <div class="phone">
        <p class="phone-head">Thank you for your order!</p>
        <BannerPreview />
      </div>
      <ul class="plain links">
        <li>
          <AppLink to="/offers">Choose who can appear on your page</AppLink>
        </li>
        <li>
          <AppLink to="/privacy">What we share</AppLink>
        </li>
      </ul>
      <p class="help mt">Next: place a test order to see it work.</p>
      <div class="onb-actions">
        <button type="button" class="btn btn-plain" onClick={props.onBack}>
          <span aria-hidden="true">← </span>Back
        </button>
        <Button
          variant="primary"
          onClick={() => {
            if (seen) toast("You're live");
            navigate('/');
          }}
        >
          Go to Home
        </Button>
      </div>
    </div>
  );
}
