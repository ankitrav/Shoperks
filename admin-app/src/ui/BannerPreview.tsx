// Picture of the Thank You banner as buyers see it (default v1 copy, U1 gift icon).
import { GiftIcon } from './kit';

export function BannerPreview() {
  return (
    <div class="tybanner" aria-label="Preview of the banner on your Thank You page" role="img">
      <span class="tybanner-icon">
        <GiftIcon size={22} />
      </span>
      <span class="tybanner-text">
        <strong>This is your shopping reward 🎁</strong>
        <span>A thank-you for your purchase. Claim one exclusive offer from our partner brands.</span>
        <span class="tybanner-link">View my rewards →</span>
      </span>
    </div>
  );
}
