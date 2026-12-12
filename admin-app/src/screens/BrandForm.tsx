// Brand details for Publish offers (SCOPE 6.1 /advertiser/brand, SCOPE_U2 3.3): name, line, website, logo,
// support email, 1 to 3 categories (same taxonomy and competitor rules as hosts), auto-apply link switch.
import { useEffect, useState } from 'preact/hooks';
import { advApi } from '../api/advertiser';
import type { AdvBrand, AdvState } from '../api/advertiser/types';
import { ApiError } from '../api/types';
import { navigate } from '../lib/router';
import { toast, useApp } from '../store';
import { CategoryPicker } from '../ui/CategoryPicker';
import { Banner, Button, Card, Page, Skel, Switch } from '../ui/kit';
import { AUTO_APPLY_AVAILABLE } from '../lib/features';

type K = 'name' | 'tagline' | 'website' | 'logo' | 'supportEmail' | 'categories';
type Errors = Partial<Record<K, string>>;

const httpsOk = (v: string) => {
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && u.hostname.includes('.');
  } catch {
    return false;
  }
};

function validate(b: { name: string; tagline: string; website: string; logo: string; supportEmail: string; categories: string[] }): Errors {
  const e: Errors = {};
  if (b.name.trim().length < 2 || b.name.trim().length > 60) e.name = 'Use 2 to 60 characters.';
  if (b.tagline.trim().length > 80) e.tagline = 'Use at most 80 characters.';
  if (!httpsOk(b.website.trim())) e.website = 'Enter your store address starting with https://, like https://pahadithreads.in';
  if (b.logo.trim() && !httpsOk(b.logo.trim())) e.logo = 'Enter an image address starting with https://, or leave it empty.';
  if (b.supportEmail.trim() && !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(b.supportEmail.trim())) e.supportEmail = 'Enter an email like help@yourshop.in, or leave it empty.';
  if (b.categories.length < 1) e.categories = 'Pick at least one.';
  return e;
}

function linkText(b: AdvBrand | null): string {
  if (!b) return 'After you save, we check that discount links work on your store.';
  const host = b.discountLink.host || 'your store';
  if (b.discountLinkForceCopy) return 'Off. Buyers copy the code and paste it at checkout.';
  if (!b.discountLink.checkedAt) return `We will check that this works on ${host} soon. Until then buyers copy the code.`;
  return b.discountLink.mode === 'auto'
    ? `Working on ${host}.`
    : `This does not work on ${host} yet, so buyers copy the code instead.`;
}

export function BrandForm() {
  const app = useApp();
  const [st, setSt] = useState<AdvState | null>(null);
  const [b, setB] = useState({ name: '', tagline: '', website: '', logo: '', supportEmail: '', categories: [] as string[], autoLink: true });
  const [errors, setErrors] = useState<Errors>({});
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    advApi.state().then((s) => {
      if (!s.enabled) {
        navigate('/my-offers', true);
        return;
      }
      setSt(s);
      // A change waiting for review is what the advertiser last asked for: show it, so saving again keeps it.
      const p = (s.brand?.pendingReview?.fields ?? {}) as Partial<Record<string, string | string[]>>;
      const x = s.brand ? { ...s.brand, ...p } as AdvBrand : null;
      setB({
        name: x?.name || app.boot.shop.name || '', tagline: x?.tagline || '', website: x?.website || (s.primaryDomain ? `https://${s.primaryDomain}` : ''),
        logo: x?.logo || '', supportEmail: x?.supportEmail || '', categories: x?.categories?.length ? x.categories : s.shopCategories || [],
        autoLink: !(x?.discountLinkForceCopy ?? false),
      });
    }, () => setErr("We couldn't load your brand details. Try again."));
    app.loadCategories().catch(() => {});
  }, []);

  const set = (p: Partial<typeof b>) => setB((x) => ({ ...x, ...p }));

  const save = async () => {
    const e = validate(b);
    setErrors(e);
    const first = Object.keys(e)[0];
    if (first) {
      document.getElementById('b-' + first)?.focus();
      return;
    }
    setSaving(true);
    setErr(null);
    try {
      const isNew = !st?.brand;
      await advApi.saveBrand({
        name: b.name.trim(), tagline: b.tagline.trim(), website: b.website.trim(), logo: b.logo.trim(),
        supportEmail: b.supportEmail.trim(), categories: b.categories, discountLinkForceCopy: !b.autoLink,
      });
      const held = !isNew && st?.brand?.reviewStatus === 'approved';
      toast(isNew ? 'Brand saved. Now create your first offer.' : held ? 'Saved. Name, line, logo, address and category changes show after a quick check by Shoperks.' : 'Saved');
      navigate('/my-offers');
    } catch (x) {
      if (x instanceof ApiError && x.code === 'website_not_own_domain') {
        const own = st?.primaryDomain ? `https://${st.primaryDomain}` : 'your store address';
        setErrors({ website: `Use your own store address, like ${own}. Links to other sites are not allowed.` });
        document.getElementById('b-website')?.focus();
      } else if (x instanceof ApiError && x.code === 'name_taken') {
        setErrors({ name: 'Another shop already uses this name. Try adding your city or one more word.' });
        document.getElementById('b-name')?.focus();
      } else {
        setErr('Something went wrong on our side. Your changes are still here. Try again.');
      }
    } finally {
      setSaving(false);
    }
  };

  const input = (k: Exclude<K, 'categories'>, label: string, type: string, help?: string, auto?: string) => (
    <div class="field mt">
      <label for={'b-' + k}>{label}</label>
      <input id={'b-' + k} type={type} value={b[k]} autoComplete={auto} aria-invalid={errors[k] ? 'true' : undefined}
        aria-describedby={[help ? `b-${k}-help` : '', errors[k] ? `b-${k}-err` : ''].filter(Boolean).join(' ') || undefined}
        onInput={(e) => set({ [k]: (e.target as HTMLInputElement).value } as Partial<typeof b>)} />
      {help && <span class="help" id={`b-${k}-help`}>{help}</span>}
      {errors[k] && (
        <span class="err" id={`b-${k}-err`}>
          {errors[k]}
        </span>
      )}
    </div>
  );

  return (
    <Page title="Brand details">
      {err && <Banner tone="critical" title={err} />}
      {st?.brand?.pendingReview && (
        <Banner tone="info" title="Changes waiting for review">
          Buyers see your approved details until Shoperks checks the change. This usually takes a day or two.
        </Banner>
      )}
      {!st ? (
        <div class="card" aria-busy="true">
          <Skel w="40%" h={18} />
          <Skel h={36} class="mt" />
          <Skel h={36} class="mt" />
        </div>
      ) : (
        <>
          <Card title="How buyers see your brand" id="brand-basics">
            {input('name', 'Brand name', 'text', undefined, 'organization')}
            {input('tagline', 'Short line (optional)', 'text', 'For example: Handwoven in the hills')}
            {input('website', 'Store address', 'url', 'Your own store address. Buyers go here when they use your offer.', 'url')}
            {input('logo', 'Logo image address (optional)', 'url', 'A square image works best.')}
            {input('supportEmail', 'Support email (optional)', 'email', 'Shown to buyers who need help with a code.', 'email')}
          </Card>
          <Card title="What you sell" id="brand-cats">
            <p class="help" id="b-cats-label">
              Pick up to 3. Your offers are never shown on shops that sell the same things, unless they allow it.
            </p>
            <div id="b-categories" tabIndex={-1}>
              <CategoryPicker categories={app.categories} value={b.categories} onChange={(v) => set({ categories: v })} labelledBy="b-cats-label" />
            </div>
            {errors.categories && <p class="err">{errors.categories}</p>}
          </Card>
          {AUTO_APPLY_AVAILABLE && <Card title="Discount links" id="brand-link">
            <Switch
              id="b-autolink"
              checked={b.autoLink}
              onChange={(v) => set({ autoLink: v })}
              label="Open my store with the code already applied"
              help="Turn this off if your theme or checkout removes the discount. Buyers can always copy the code."
            />
            <p class="help mt" role="status">
              {linkText(st.brand)}
            </p>
          </Card>}
          <div class="row-wrap form-actions">
            <Button variant="primary" loading={saving} onClick={save}>
              Save brand
            </Button>
            <Button onClick={() => navigate('/my-offers')} disabled={saving}>
              Cancel
            </Button>
          </div>
        </>
      )}
    </Page>
  );
}
