// Offers on my store: on/off, hidden kinds of shops, shops like yours, approval mode, max offers,
// partner shop list (allow/block) and a live preview of what buyers see.
import { useEffect, useMemo, useState } from 'preact/hooks';
import { api } from '../api';
import type { Brand, BrandRule, HostSettings } from '../api/types';
import { brandVisibility, previewOrder } from '../lib/visibility';
import { catLabel, toast, useApp } from '../store';
import { Badge, Banner, BrandMark, Button, Card, Page, SaveBar, Skel, Switch, Tone } from '../ui/kit';

type Tab = 'all' | 'showing' | 'blocked' | 'similar';
const TABS: { id: Tab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'showing', label: 'Showing' },
  { id: 'blocked', label: 'Blocked' },
  { id: 'similar', label: 'Sell like you' },
];

const EDITABLE: (keyof HostSettings)[] = ['allowSameCategory', 'approvalMode', 'maxOffers', 'blockedCategories'];

function diff(a: HostSettings, b: HostSettings): Partial<HostSettings> {
  const out: Partial<HostSettings> = {};
  for (const k of EDITABLE) if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) (out as any)[k] = b[k];
  return out;
}

function status(reason: string | undefined, visible: boolean, rule: BrandRule): { tone: Tone; text: string } {
  if (visible) return rule === 'allow' ? { tone: 'success', text: 'Allowed' } : { tone: 'success', text: 'Showing' };
  switch (reason) {
    case 'blocked':
      return { tone: 'critical', text: 'Blocked' };
    case 'needs_ok':
      return { tone: 'attention', text: 'Waiting for your OK' };
    case 'same_category':
      return { tone: 'neutral', text: 'Hidden: sells like you' };
    case 'category_blocked':
      return { tone: 'neutral', text: 'Hidden: a kind of shop you hid' };
    case 'no_category':
      return { tone: 'neutral', text: 'Hidden: shop type not set yet' };
    case 'host_no_category':
      return { tone: 'attention', text: 'Hidden until you pick what you sell' };
    case 'no_live_offer':
      return { tone: 'neutral', text: 'No offer running right now' };
    default:
      return { tone: 'neutral', text: 'Not showing right now' };
  }
}

export function HostOffers() {
  const app = useApp();
  const { boot } = app;
  const saved = boot.settings;
  const [draft, setDraft] = useState<HostSettings>(saved);
  const [brands, setBrands] = useState<Brand[] | null>(null);
  const [brandsErr, setBrandsErr] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState(false);
  const [tab, setTab] = useState<Tab>('all');
  const [q, setQ] = useState('');
  const [busyBrand, setBusyBrand] = useState<string | null>(null);
  const hostCats = boot.shop.categories || [];

  const loadBrands = async () => {
    setBrandsErr(false);
    try {
      setBrands(await api.brands('all'));
    } catch {
      setBrandsErr(true);
    }
  };

  useEffect(() => {
    loadBrands();
    app.loadCategories().catch(() => {});
  }, []);

  const changes = diff(saved, draft);
  const dirty = Object.keys(changes).length > 0;

  // Visibility with the unsaved settings, so badges and preview react instantly.
  const view = useMemo(
    () =>
      (brands || []).map((b) => {
        const v = brandVisibility(b, draft, hostCats);
        // Server may know more (no live offer, currency). Trust it for "visible" when nothing local hides the brand.
        const serverOnly = !dirty && !b.visible && v.visible;
        return { ...b, visible: serverOnly ? false : v.visible, reason: serverOnly ? b.reason : v.reason, sameCategory: v.sameCategory };
      }),
    [brands, draft, hostCats.join(','), dirty],
  );

  const setField = <K extends keyof HostSettings>(k: K, v: HostSettings[K]) => setDraft((d) => ({ ...d, [k]: v }));

  const save = async () => {
    setSaving(true);
    setSaveErr(false);
    try {
      const s = await api.putSettings(changes);
      app.setBoot((b) => ({ ...b, settings: s }));
      setDraft(s);
      toast('Saved');
      loadBrands();
    } catch {
      setSaveErr(true); // unsaved changes are kept
    } finally {
      setSaving(false);
    }
  };

  // Master switch saves at once (most urgent control), with Undo.
  const setEnabled = async (on: boolean, undo = true) => {
    app.setBoot((b) => ({ ...b, settings: { ...b.settings, offersEnabled: on } }));
    setDraft((d) => ({ ...d, offersEnabled: on }));
    try {
      const s = await api.putSettings({ offersEnabled: on });
      app.setBoot((b) => ({ ...b, settings: { ...b.settings, offersEnabled: s.offersEnabled } }));
      if (undo)
        toast(on ? 'Partner offers are on' : 'Partner offers are off', {
          action: 'Undo',
          onAction: () => setEnabled(!on, false),
        });
    } catch {
      app.setBoot((b) => ({ ...b, settings: { ...b.settings, offersEnabled: !on } }));
      setDraft((d) => ({ ...d, offersEnabled: !on }));
      toast("Couldn't save. Try again.", { error: true });
    }
  };

  const setRule = async (b: Brand, rule: BrandRule, undo = true) => {
    const prev = b.rule;
    setBusyBrand(b.brandId);
    setBrands((list) => list && list.map((x) => (x.brandId === b.brandId ? { ...x, rule } : x)));
    try {
      const r = await api.setBrandRule(b.brandId, rule);
      setBrands((list) => list && list.map((x) => (x.brandId === b.brandId ? { ...x, rule: r.rule, visible: r.visible } : x)));
      if (undo) {
        const msg = rule === 'block' ? `${b.name} blocked` : rule === 'allow' ? `${b.name} allowed` : `${b.name} unblocked`;
        toast(msg, { action: 'Undo', onAction: () => setRule({ ...b, rule }, prev, false) });
      }
    } catch {
      setBrands((list) => list && list.map((x) => (x.brandId === b.brandId ? { ...x, rule: prev } : x)));
      toast(`Couldn't update ${b.name}. Try again.`, { error: true });
    } finally {
      setBusyBrand(null);
    }
  };

  const shown = view.filter((b) => {
    if (tab === 'showing' && !b.visible) return false;
    if (tab === 'blocked' && b.rule !== 'block') return false;
    if (tab === 'similar' && !b.sameCategory) return false;
    if (q && !b.name.toLowerCase().includes(q.toLowerCase())) return false;
    return true;
  });
  const preview = previewOrder(view.filter((b) => b.visible), draft.maxOffers);
  const myCats = hostCats.map((c) => catLabel(app.categories, c)).join(', ');

  // Wait for the (cached) category list so the long chip list does not shift the page in (CLS).
  if (!app.categories) {
    return (
      <Page title="Offers on my store">
        <div class="card" aria-busy="true">
          <Skel w="50%" />
          <Skel h={120} class="mt" />
        </div>
      </Page>
    );
  }

  return (
    <Page title="Offers on my store">
      {saveErr && (
        <Banner tone="critical" title="We couldn't save your changes.">
          Something went wrong on our side. Your changes are still here. Try Save again.
        </Banner>
      )}
      <div class="grid-2-1">
        <div class="stack">
          <Card class="card-master">
            <Switch
              id="sw-enabled"
              checked={boot.settings.offersEnabled}
              onChange={(v) => setEnabled(v)}
              label={<strong>Show partner offers to my buyers</strong>}
              help={
                boot.settings.offersEnabled
                  ? 'Buyers see the banner on your Thank You page after they pay.'
                  : 'Your banner is hidden. Buyers see your normal Thank You page.'
              }
            />
          </Card>

          <Card title="Shops like yours" id="similar">
            <p>
              Shops that sell the same things as you{myCats ? ` (${myCats})` : ''} are hidden, so you never send buyers to a competitor.
            </p>
            <Switch
              id="sw-same"
              checked={draft.allowSameCategory}
              onChange={(v) => setField('allowSameCategory', v)}
              label="Allow them anyway (they will show last)"
              help="If you allow them, they always appear after every other shop."
            />
          </Card>

          <Card title="Hide these kinds of shops" id="hidecats" sub="Offers from these kinds of shops won't show to your buyers.">
            {!app.categories ? (
              <Skel h={80} />
            ) : (
              <fieldset class="chips">
                <legend class="sr-only">Kinds of shops to hide</legend>
                {app.categories
                  .filter((c) => !hostCats.includes(c.code))
                  .map((c) => {
                    const on = draft.blockedCategories.includes(c.code);
                    return (
                      <label key={c.code} class={'chip' + (on ? ' chip-on' : '')}>
                        <input
                          type="checkbox"
                          checked={on}
                          onChange={() =>
                            setField('blockedCategories', on ? draft.blockedCategories.filter((x) => x !== c.code) : [...draft.blockedCategories, c.code])
                          }
                        />
                        {c.label}
                      </label>
                    );
                  })}
              </fieldset>
            )}
          </Card>

          <Card title="How offers are picked" id="picking">
            <Switch
              id="sw-manual"
              checked={draft.approvalMode === 'manual'}
              onChange={(v) => setField('approvalMode', v ? 'manual' : 'auto')}
              label="Let me OK new shops first"
              help="When this is on, a shop shows to your buyers only after you tap Allow."
            />
            {/* Migration 023: in manual mode with nothing allowed, the Thank You banner stays hidden. */}
            {draft.approvalMode === 'manual' && brands !== null && !brands.some((b) => b.rule === 'allow') && (
              <div class="mt">
                <Banner tone="warning" title="Your Thank You banner is hidden until you allow at least one shop.">
                  Tap Allow on a partner shop below. Your buyers see only shops you allowed.
                </Banner>
              </div>
            )}
            <div class="field mt">
              <label for="max-offers">How many offers a buyer can pick from</label>
              <select id="max-offers" value={String(draft.maxOffers)} onChange={(e) => setField('maxOffers', Number((e.target as HTMLSelectElement).value))}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
              <span class="help">Each buyer can claim one offer.</span>
            </div>
          </Card>

          <Card title="Partner shops" id="brands">
            <div class="tabs" role="group" aria-label="Filter partner shops">
              {TABS.map((t) => (
                <button key={t.id} type="button" class={'tab' + (tab === t.id ? ' tab-on' : '')} aria-pressed={tab === t.id ? 'true' : 'false'} onClick={() => setTab(t.id)}>
                  {t.label}
                </button>
              ))}
            </div>
            {brands && brands.length > 10 && (
              <div class="field mt">
                <label for="brand-q">Search shops</label>
                <input id="brand-q" type="search" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
              </div>
            )}
            {brandsErr ? (
              <Banner tone="critical" title="We couldn't load partner shops." action={<Button onClick={loadBrands}>Try again</Button>} />
            ) : !brands ? (
              [0, 1, 2, 3].map((i) => (
                <div class="brandrow" key={i} aria-hidden="true">
                  <Skel w="36px" h={36} />
                  <Skel w="60%" />
                </div>
              ))
            ) : brands.length === 0 ? (
              <p class="muted mt">No partner shops yet. We'll add them as they join.</p>
            ) : shown.length === 0 ? (
              <p class="muted mt">No shops in this list.</p>
            ) : (
              <ul class="plain">
                {shown.map((b) => {
                  const st = status(b.reason, b.visible, b.rule);
                  const busy = busyBrand === b.brandId;
                  return (
                    <li class="brandrow brandrow-full" key={b.brandId}>
                      <BrandMark name={b.name} logo={b.logo} />
                      <div class="brand-info">
                        <p>
                          <strong>{b.name}</strong> <span class="muted">{b.categories.map((c) => catLabel(app.categories, c)).join(', ')}</span>
                        </p>
                        <p class="small">{b.tagline}</p>
                        <Badge tone={st.tone}>{st.text}</Badge>
                      </div>
                      <div class="brand-actions">
                        {b.rule === 'block' ? (
                          <Button onClick={() => setRule(b, null)} disabled={busy}>
                            Unblock<span class="sr-only"> {b.name}</span>
                          </Button>
                        ) : (
                          <>
                            {draft.approvalMode === 'manual' && b.rule !== 'allow' && (
                              <Button onClick={() => setRule(b, 'allow')} disabled={busy}>
                                Allow<span class="sr-only"> {b.name}</span>
                              </Button>
                            )}
                            <Button onClick={() => setRule(b, 'block')} disabled={busy}>
                              Block<span class="sr-only"> {b.name}</span>
                            </Button>
                          </>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>

        <aside class="card preview-card" aria-labelledby="pv-h">
          <h2 id="pv-h">Live preview</h2>
          <p class="sub">What a buyer sees after clicking your banner, with your settings{dirty ? ' (not saved yet)' : ''}.</p>
          <div class="rewards">
            <p class="rewards-title">You've unlocked rewards</p>
            {!boot.settings.offersEnabled ? (
              <p class="muted center">Partner offers are off. Buyers won't see the banner.</p>
            ) : !brands ? (
              <Skel h={160} />
            ) : preview.length === 0 ? (
              <p class="muted center">No shops match your settings right now, so buyers won't see offers.</p>
            ) : (
              preview.map((b) => (
                <div class="offer" key={b.brandId}>
                  <p class="offer-brand">{b.name}</p>
                  <p class="offer-title">{b.tagline}</p>
                  <p class="small muted">Exclusive for buyers of partner shops.</p>
                  <span class="offer-cta" aria-hidden="true">
                    Claim this offer
                  </span>
                </div>
              ))
            )}
          </div>
        </aside>
      </div>
      {dirty && <SaveBar saving={saving} onSave={save} onDiscard={() => { setDraft(saved); setSaveErr(false); }} />}
    </Page>
  );
}
