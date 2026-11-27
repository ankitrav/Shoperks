// Client copy of the host-side eligibility rules in SCOPE 7.1 (brand level only).
// Used by the mock API and by the live preview on "Offers on my store" so unsaved
// changes show their effect instantly. The server stays the source of truth.
import { Brand, CategoryCode, HostSettings } from '../api/types';

export interface Visibility {
  visible: boolean;
  reason?: string;
  sameCategory: boolean;
}

export function brandVisibility(
  b: Pick<Brand, 'categories' | 'rule'>,
  s: HostSettings,
  hostCats: CategoryCode[],
): Visibility {
  const sameCategory = b.categories.some((c) => hostCats.includes(c));
  if (b.rule === 'block') return { visible: false, reason: 'blocked', sameCategory };
  if (s.approvalMode === 'manual' && b.rule !== 'allow') return { visible: false, reason: 'needs_ok', sameCategory };
  if (b.categories.some((c) => s.blockedCategories.includes(c)))
    return { visible: false, reason: 'category_blocked', sameCategory };
  if (sameCategory && !s.allowSameCategory) return { visible: false, reason: 'same_category', sameCategory };
  if (b.categories.length === 0) return { visible: false, reason: 'no_category', sameCategory };
  return { visible: true, sameCategory };
}

/** Order used in the preview: other shops first, shops like yours always last (tier 1). */
export function previewOrder<T extends { name: string; sameCategory: boolean }>(list: T[], max: number): T[] {
  return [...list]
    .sort((a, b) => Number(a.sameCategory) - Number(b.sameCategory) || a.name.localeCompare(b.name))
    .slice(0, max);
}
