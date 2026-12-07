// Picture of the Thank You banner as buyers see it (default copy, U1 gift icon). Matches bannerCopy() in
// shopify-app/extensions/thank-you-perks/src/ThankYou.jsx: the store's own thank-you gift, no partner
// brand names in checkout (App Store 5.6.3 fallback).
import { useApp } from '../store';
import { GiftIcon } from './kit';

export function BannerPreview() {
  const name = (useApp().boot?.shop?.name || '').trim().slice(0, 60);
  return (
    <div class="tybanner" aria-label="Preview of the banner on your Thank You page" role="img">
      <span class="tybanner-icon">
        <GiftIcon size={22} />
      </span>
      <span class="tybanner-text">
        <strong>{name ? `A thank-you gift from ${name} 🎁` : 'A thank-you gift for you 🎁'}</strong>
        <span>Thanks for your order. Your gift is ready to claim.</span>
        <span class="tybanner-link">Claim my gift →</span>
      </span>
    </div>
  );
}
