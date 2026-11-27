// Toasts: App Bridge toast inside the admin, our own aria-live toast elsewhere (mock/local).
import { useEffect, useState } from 'preact/hooks';
import { bridgeToast } from '../lib/bridge';

interface T {
  id: number;
  msg: string;
  action?: string;
  onAction?: () => void;
  error?: boolean;
}

let items: T[] = [];
let seq = 0;
const subs = new Set<(t: T[]) => void>();
const emit = () => subs.forEach((s) => s(items));

export function signalToast(msg: string, opts: { action?: string; onAction?: () => void; error?: boolean } = {}) {
  const bt = bridgeToast();
  if (bt) {
    bt.show(msg, { duration: 4000, action: opts.action, onAction: opts.onAction, isError: opts.error });
    return;
  }
  const t: T = { id: ++seq, msg, ...opts };
  items = [...items.slice(-2), t];
  emit();
  setTimeout(() => dismiss(t.id), opts.action ? 6000 : 4000);
}

function dismiss(id: number) {
  items = items.filter((x) => x.id !== id);
  emit();
}

export function Toasts() {
  const [list, setList] = useState<T[]>(items);
  useEffect(() => {
    subs.add(setList);
    return () => void subs.delete(setList);
  }, []);
  return (
    <div class="toasts" aria-live="polite" role="status">
      {list.map((t) => (
        <div key={t.id} class={'toast' + (t.error ? ' toast-error' : '')}>
          <span>{t.msg}</span>
          {t.action && (
            <button
              type="button"
              class="toast-action"
              onClick={() => {
                t.onAction?.();
                dismiss(t.id);
              }}
            >
              {t.action}
            </button>
          )}
          <button type="button" class="toast-close" aria-label="Close message" onClick={() => dismiss(t.id)}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
