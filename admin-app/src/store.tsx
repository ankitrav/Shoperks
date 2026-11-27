// App-wide state: bootstrap payload, category list and toasts.
import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import { signalToast } from './ui/toast';
import type { Bootstrap, Category } from './api/types';

export interface AppState {
  boot: Bootstrap;
  setBoot: (fn: (b: Bootstrap) => Bootstrap) => void;
  reloadBoot: () => Promise<Bootstrap | null>;
  categories: Category[] | null;
  loadCategories: () => Promise<Category[]>;
}

export const AppCtx = createContext<AppState | null>(null);

export function useApp(): AppState {
  const v = useContext(AppCtx);
  if (!v) throw new Error('AppCtx missing');
  return v;
}

export const toast = signalToast;

export function catLabel(cats: Category[] | null, code: string): string {
  return cats?.find((c) => c.code === code)?.label ?? code.replace(/_/g, ' ');
}
