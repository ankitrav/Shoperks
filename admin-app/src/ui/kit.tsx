// Small component kit with the Polaris look (tokens in styles.css). Kept in one file so it can be
// swapped for Polaris web components (s-page, s-section, s-button, s-switch, s-badge, s-banner)
// once they can be verified inside the admin (see docs/v2/ui/README.md, "Polaris").
import { ComponentChildren, JSX } from 'preact';
import { Route, href, linkClick } from '../lib/router';

export function Page(props: {
  title: string;
  primary?: ComponentChildren;
  children: ComponentChildren;
  helpRoute?: boolean;
}) {
  return (
    <main class="page" id="main">
      <header class="page-head">
        <h1>{props.title}</h1>
        <div class="page-actions">
          {props.helpRoute !== false && <AppLink to="/help">Need help?</AppLink>}
          {props.primary && <div class="page-primary">{props.primary}</div>}
        </div>
      </header>
      {props.children}
      <Footer />
    </main>
  );
}

export function Footer() {
  return (
    <footer class="foot">
      <AppLink to="/privacy">What we share</AppLink>
      <span aria-hidden="true"> · </span>
      <AppLink to="/help">Need help?</AppLink>
    </footer>
  );
}

export function AppLink(props: { to: Route; children: ComponentChildren; class?: string }) {
  return (
    <a href={href(props.to)} onClick={linkClick(props.to)} class={props.class || 'link'}>
      {props.children}
    </a>
  );
}

export function Card(props: { title?: string; sub?: ComponentChildren; children?: ComponentChildren; class?: string; aside?: ComponentChildren; id?: string }) {
  const hid = props.id ? props.id + '-h' : undefined;
  return (
    <section class={'card ' + (props.class || '')} aria-labelledby={props.title ? hid : undefined} id={props.id}>
      {(props.title || props.aside) && (
        <div class="card-head">
          {props.title && <h2 id={hid}>{props.title}</h2>}
          {props.aside}
        </div>
      )}
      {props.sub && <p class="sub">{props.sub}</p>}
      {props.children}
    </section>
  );
}

type BtnProps = JSX.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'plain' | 'critical';
  loading?: boolean;
};

export function Button({ variant = 'secondary', loading, children, disabled, class: cls, ...rest }: BtnProps) {
  return (
    <button
      type="button"
      {...rest}
      class={`btn btn-${variant} ${cls || ''}`}
      disabled={disabled || loading}
      aria-busy={loading ? 'true' : undefined}
    >
      {loading && <span class="spin" aria-hidden="true" />}
      {children}
    </button>
  );
}

export function ExtLink(props: { href: string; children: ComponentChildren; button?: 'primary' | 'secondary' }) {
  return (
    <a
      href={props.href}
      target="_blank"
      rel="noopener noreferrer"
      class={props.button ? `btn btn-${props.button}` : 'link'}
    >
      {props.children}
      <span class="sr-only"> (opens in a new tab)</span>
      <span aria-hidden="true"> ↗</span>
    </a>
  );
}

/** Accessible switch: button role=switch with visible On/Off text. */
export function Switch(props: { checked: boolean; onChange: (v: boolean) => void; label: ComponentChildren; help?: ComponentChildren; id: string; disabled?: boolean; showState?: boolean }) {
  const helpId = props.help ? props.id + '-help' : undefined;
  return (
    <div class="switch-row">
      <div class="switch-text">
        <span id={props.id + '-label'} class="switch-label">
          {props.label}
        </span>
        {props.help && (
          <span id={helpId} class="help">
            {props.help}
          </span>
        )}
      </div>
      <button
        type="button"
        role="switch"
        id={props.id}
        aria-checked={props.checked ? 'true' : 'false'}
        aria-labelledby={props.id + '-label'}
        aria-describedby={helpId}
        disabled={props.disabled}
        class="switch"
        onClick={() => props.onChange(!props.checked)}
      >
        <span class="switch-track" aria-hidden="true">
          <span class="switch-thumb" />
        </span>
        {props.showState !== false && <span class="switch-state">{props.checked ? 'On' : 'Off'}</span>}
      </button>
    </div>
  );
}

export type Tone = 'success' | 'info' | 'warning' | 'critical' | 'neutral' | 'attention';

export function Badge(props: { tone?: Tone; children: ComponentChildren }) {
  return <span class={`badge badge-${props.tone || 'neutral'}`}>{props.children}</span>;
}

export function Banner(props: { tone: Tone; title?: string; children?: ComponentChildren; action?: ComponentChildren }) {
  const urgent = props.tone === 'critical' || props.tone === 'warning';
  return (
    <div class={`banner banner-${props.tone}`} role={urgent ? 'alert' : 'status'}>
      <div class="banner-body">
        {props.title && <p class="banner-title">{props.title}</p>}
        {props.children && <div>{props.children}</div>}
      </div>
      {props.action && <div class="banner-action">{props.action}</div>}
    </div>
  );
}

export function Skel(props: { w?: string; h?: number; class?: string }) {
  return <span class={'skel ' + (props.class || '')} style={{ width: props.w || '100%', height: (props.h || 14) + 'px' }} aria-hidden="true" />;
}

/** Contextual save bar: appears only when there are unsaved changes. */
export function SaveBar(props: { onSave: () => void; onDiscard: () => void; saving: boolean }) {
  return (
    <div class="savebar" role="region" aria-label="Unsaved changes">
      <span class="savebar-msg">Unsaved changes</span>
      <div class="savebar-actions">
        <Button variant="secondary" onClick={props.onDiscard} disabled={props.saving}>
          Discard
        </Button>
        <Button variant="primary" onClick={props.onSave} loading={props.saving}>
          Save
        </Button>
      </div>
    </div>
  );
}

export function GiftIcon(props: { size?: number }) {
  const s = props.size || 20;
  return (
    <svg width={s} height={s} viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
      <rect x="3" y="8" width="18" height="4" rx="1" />
      <path d="M12 8v13M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7" />
      <path d="M7.5 8a2.5 2.5 0 0 1 0-5C11 3 12 8 12 8s1-5 4.5-5a2.5 2.5 0 0 1 0 5" />
    </svg>
  );
}

const LOGO_COLORS = ['#8a3b5f', '#6b4423', '#2e6b3a', '#2a4f9c', '#9c4a1f', '#5b4a9c', '#1f6f78', '#7a5b00'];

export function BrandMark(props: { name: string; logo?: string | null }) {
  let h = 0;
  for (const c of props.name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  if (props.logo) return <img class="brandmark" src={props.logo} alt="" width={36} height={36} loading="lazy" />;
  return (
    <span class="brandmark" style={{ background: LOGO_COLORS[h % LOGO_COLORS.length] }} aria-hidden="true">
      {props.name.charAt(0).toUpperCase()}
    </span>
  );
}
