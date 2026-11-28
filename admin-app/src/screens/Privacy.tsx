// "What we share" (SCOPE 9, copy per UX 4.8 adjusted to what Update 1 really does).
import { PRIVACY_URL, SUPPORT_EMAIL } from '../lib/format';
import { Card, ExtLink, Page } from '../ui/kit';

export function Privacy() {
  return (
    <Page title="What we share" primary={<ExtLink href={PRIVACY_URL} button="primary">Read the full privacy policy</ExtLink>}>
      <Card title="The short version" id="short">
        <p class="lead-strong">No customer details leave your store unless the buyer says yes.</p>
      </Card>
      <Card title="What the banner sends" id="banner">
        <p>
          When the banner shows, it sends us your store address and the order number. When a buyer clicks it, it also sends the order
          total and currency, so we can pick offers that fit. No name, email, phone or address.
        </p>
      </Card>
      <Card title="What we read from Shopify" id="shopify">
        <p>Right now, nothing about your orders or customers. We only read your store name, currency and time zone.</p>
      </Card>
      <Card title="When a buyer claims a gift" id="claim">
        <p>
          They type their email and tick a box to agree. Only then do we keep the email, so we can give them their code. We never send
          it to you or to any partner shop.
        </p>
      </Card>
      <Card title="What partner shops get" id="partners">
        <p>Only totals, like how many coupons were claimed. Never your store name and never your buyers' details.</p>
      </Card>
      <Card title="How long we keep it" id="keep">
        <ul class="bullets">
          <li>Claim emails are deleted automatically after 12 months.</li>
          <li>If you uninstall Shoperks, Shopify asks us to delete your store's data 48 hours later, and we do.</li>
          <li>If a buyer asks us to delete their data, Shopify tells us and we delete it automatically. If a buyer asks to see their data, we answer within 30 days.</li>
        </ul>
      </Card>
      <Card title="Questions" id="q">
        <p>
          Email us at <a class="link" href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.
        </p>
      </Card>
    </Page>
  );
}
