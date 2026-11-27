// Category tiles (pick 1 to 3). Used in onboarding step 1 and Settings.
import { useState } from 'preact/hooks';
import type { Category, CategoryCode } from '../api/types';
import { Skel } from './kit';

const ICON: Record<string, string> = {
  fashion_apparel: '👕', footwear: '👟', jewelry_watches: '💍', bags_luggage: '👜', eyewear: '👓',
  beauty_skincare: '🧴', beauty_makeup: '💄', haircare: '💇', fragrance: '🌸', grooming_personal_care: '🪒',
  health_supplements: '💊', wellness_ayurveda: '🌿', fitness_sports: '🏏', food_snacks: '🍪', beverages: '☕',
  home_decor: '🕯️', kitchen_dining: '🍳', furniture: '🛋️', electronics: '🎧', mobile_accessories: '🔌',
  baby_kids: '🧸', toys_games: '🎲', pets: '🐾', books_stationery: '📚', art_crafts: '🎨', gifts: '🎁', other: '✨',
};

export const MAX_CATS = 3;

export function CategoryPicker(props: {
  categories: Category[] | null;
  value: CategoryCode[];
  onChange: (v: CategoryCode[]) => void;
  labelledBy: string;
}) {
  const [limitMsg, setLimitMsg] = useState(false);
  if (!props.categories) {
    return (
      <div class="tiles" aria-hidden="true">
        {Array.from({ length: 12 }, (_, i) => (
          <Skel key={i} h={64} class="tile-skel" />
        ))}
      </div>
    );
  }
  const toggle = (code: string) => {
    const on = props.value.includes(code);
    if (!on && props.value.length >= MAX_CATS) {
      setLimitMsg(true);
      return;
    }
    setLimitMsg(false);
    props.onChange(on ? props.value.filter((c) => c !== code) : [...props.value, code]);
  };
  return (
    <div>
      <div class="tiles" role="group" aria-labelledby={props.labelledBy}>
        {props.categories.map((c) => {
          const on = props.value.includes(c.code);
          return (
            <button key={c.code} type="button" class={'tile' + (on ? ' tile-on' : '')} aria-pressed={on ? 'true' : 'false'} onClick={() => toggle(c.code)}>
              <span class="tile-icon" aria-hidden="true">
                {ICON[c.code] || '🛍️'}
              </span>
              <span>{c.label}</span>
              {on && <span class="tile-tick" aria-hidden="true">✓</span>}
            </button>
          );
        })}
      </div>
      <p class="help" aria-live="polite">
        {limitMsg ? `You can pick up to ${MAX_CATS}. Tap one to remove it first.` : `Picked ${props.value.length} of up to ${MAX_CATS}.`}
      </p>
    </div>
  );
}
