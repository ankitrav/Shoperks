import { useEffect, useState } from 'preact/hooks';
import { api } from '../api';
import { editorUrl } from '../lib/format';
import { HEALTH_TEXT, bannerHealth } from '../lib/health';
import { navigate } from '../lib/router';
import { catLabel, toast, useApp } from '../store';
import { CategoryPicker } from '../ui/CategoryPicker';
import { AppLink, Badge, Banner, Button, Card, ExtLink, Page } from '../ui/kit';
import { LearningCard } from '../ui/LearningCard';

export function Settings() {
  const app = useApp();
  const { boot } = app;
  const cats = boot.shop.categories || [];
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState<string[]>(cats);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const health = bannerHealth(boot);

  useEffect(() => {
    app.loadCategories().catch(() => {});
  }, []);

  const saveCats = async () => {
    if (!value.length) {
      setErr('Pick at least one.');
      return;
    }
    setSaving(true);
    setErr(null);
    try {
      await api.saveCategories(value);
      app.setBoot((b) => ({ ...b, shop: { ...b.shop, categories: value } }));
      setEditing(false);
      toast('Saved');
    } catch {
      setErr('Something went wrong on our side. Try again.');
    } finally {
      setSaving(false);
    }
  };

  const check = async () => {
    setChecking(true);
    await app.reloadBoot();
    setChecking(false);
  };

  return (
    <Page title="Settings">
      <Card
        title="Your store"
        id="store"
        aside={
          !editing && (
            <Button
              onClick={() => {
                setValue(cats);
                setEditing(true);
              }}
            >
              Change<span class="sr-only"> what you sell</span>
            </Button>
          )
        }
      >
        {!editing ? (
          <p>
            <span class="muted">What you sell: </span>
            {cats.length ? cats.map((c) => catLabel(app.categories, c)).join(', ') : 'Not picked yet'}
          </p>
        ) : (
          <>
            <p class="help" id="store-cats">
              Pick up to 3. Shops that sell the same things as you are hidden from your buyers.
            </p>
            {err && <Banner tone="critical">{err}</Banner>}
            <CategoryPicker categories={app.categories} value={value} onChange={setValue} labelledBy="store-cats" />
            <div class="row-wrap mt">
              <Button variant="primary" onClick={saveCats} loading={saving}>
                Save
              </Button>
              <Button onClick={() => setEditing(false)} disabled={saving}>
                Cancel
              </Button>
            </div>
          </>
        )}
      </Card>

      <Card title="What you use Shoperks for" id="roles">
        <ul class="plain roles">
          <li>
            <div>
              <strong>Show offers on my Thank You page</strong>
              <p class="help">Your buyers get a thank-you gift from partner shops.</p>
            </div>
            <div class="role-state">
              <Badge tone={boot.settings.offersEnabled ? 'success' : 'neutral'}>{boot.settings.offersEnabled ? 'On' : 'Off'}</Badge>
              <AppLink to="/offers">Change</AppLink>
            </div>
          </li>
          <li>
            <div>
              <strong>Publish my offers on other shops</strong>
              <p class="help">Show your own offer to buyers on other shops. You'll pay only when someone uses your code.</p>
            </div>
            <div class="role-state">
              <Badge tone={boot.roles.advertiser ? 'success' : 'neutral'}>{boot.roles.advertiser ? 'On' : 'Off'}</Badge>
              <AppLink to="/my-offers">{boot.roles.advertiser ? 'Change' : 'Turn on'}</AppLink>
            </div>
          </li>
        </ul>
      </Card>

      {boot.roles.advertiser && <LearningCard />}

      <Card title="Banner" id="banner">
        <p class="row-wrap">
          <Badge tone={health === 'live' ? 'success' : health === 'waiting' ? 'info' : 'attention'}>
            {health === 'live' ? 'Live' : health === 'waiting' ? 'Waiting' : health === 'missing' ? 'Check it' : 'Not added'}
          </Badge>
          <span role="status" aria-live="polite">
            {checking ? 'Checking...' : HEALTH_TEXT[health]}
          </span>
        </p>
        <p class="help mt">To change the banner's words, open the checkout editor and click the Shoperks banner.</p>
        <div class="row-wrap mt">
          <ExtLink href={editorUrl(boot.shop.domain)} button="secondary">
            Open the checkout editor
          </ExtLink>
          <Button onClick={check} loading={checking}>
            Check again
          </Button>
        </div>
      </Card>

      <Card title="Setup guide" id="guide">
        <p class="help">Go through the 3 setup steps again. Your settings stay as they are.</p>
        <p class="mt">
          <Button onClick={() => navigate('/onboarding')}>Restart setup guide</Button>
        </p>
      </Card>

      <Card title="Privacy and help" id="more">
        <ul class="plain links">
          <li>
            <AppLink to="/privacy">What we share</AppLink>
          </li>
          <li>
            <AppLink to="/help">Help and contact</AppLink>
          </li>
        </ul>
      </Card>
    </Page>
  );
}
