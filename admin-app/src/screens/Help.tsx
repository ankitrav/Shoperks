import { SUPPORT_EMAIL } from '../lib/format';
import { AppLink, Card, Page } from '../ui/kit';

const FAQ: { q: string; a: preact.ComponentChildren }[] = [
  {
    q: 'What does Shoperks do?',
    a: 'After a buyer pays, your Thank You page shows a small banner with a thank-you gift. The buyer can claim one coupon from a partner shop.',
  },
  {
    q: 'I added the banner but Home says it is not live.',
    a: (
      <>
        Open the checkout editor, check that the Shoperks Perks Banner is on the Thank you page, and tap Save. Then go to Settings and tap
        Check again. After an app update, Shopify sometimes removes the banner, so you may need to add it back.
      </>
    ),
  },
  {
    q: 'Will my buyers see my competitors?',
    a: (
      <>
        No. Shops that sell the same things as you are hidden by default. You can also hide whole kinds of shops, or block any shop, in{' '}
        <AppLink to="/offers">Offers on my store</AppLink>.
      </>
    ),
  },
  {
    q: 'How do I turn it off?',
    a: (
      <>
        Go to <AppLink to="/offers">Offers on my store</AppLink> and switch off "Show partner offers to my buyers". Your Thank You page goes
        back to normal on the next order.
      </>
    ),
  },
  {
    q: 'Do you get my customers\' details?',
    a: (
      <>
        No. A buyer's email reaches us only if they claim a gift and agree. See <AppLink to="/privacy">What we share</AppLink>.
      </>
    ),
  },
  {
    q: 'Does it cost anything?',
    a: 'No. Showing partner offers on your Thank You page is free.',
  },
];

export function Help() {
  return (
    <Page
      title="Help"
      helpRoute={false}
      primary={
        <a class="btn btn-primary" href={`mailto:${SUPPORT_EMAIL}`}>
          Email us
        </a>
      }
    >
      <Card title="Common questions" id="faq">
        {FAQ.map((f) => (
          <details class="faq" key={f.q}>
            <summary>{f.q}</summary>
            <div class="faq-a">{f.a}</div>
          </details>
        ))}
      </Card>
      <Card title="Talk to a person" id="contact">
        <p>
          Email us at <a class="link" href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>. We reply within 1 working day.
        </p>
      </Card>
    </Page>
  );
}
