import assert from 'node:assert/strict';
import test from 'node:test';

import {
  collectStripeRevenueHints,
  parseAutopilotReferenceId,
  summarizeStripeRevenue,
} from '../src/money/stripe-revenue.js';

test('parseAutopilotReferenceId separates run and offer profile', () => {
  assert.deepEqual(
    parseAutopilotReferenceId('money-20260828-abc__free-page-starter'),
    { runId: 'money-20260828-abc', offerProfile: 'free-page-starter' }
  );
});


test('parseAutopilotReferenceId rejects unrelated legacy client references', () => {
  assert.deepEqual(parseAutopilotReferenceId('Cg-NVNIbxWPDBqX7OmllJQqjxy2t3KA_U2DqQBjcPQ8'), {
    runId: '',
    offerProfile: ''
  });
  assert.deepEqual(parseAutopilotReferenceId('portal-user__'), {
    runId: '',
    offerProfile: ''
  });
});

test('summarizeStripeRevenue attributes paid checkouts and calculates MRR', () => {
  const result = summarizeStripeRevenue({
    paymentLinks: [
      { id: 'plink_upgrade', url: 'https://buy.stripe.com/upgrade', metadata: { offer: 'website-upgrade' } },
    ],
    sessions: [
      { id: 'cs_test_1', currency: 'usd', payment_status: 'paid', amount_total: 500, client_reference_id: 'money-run-1__free-page-starter', payment_link: 'plink_upgrade', created: 10 },
      { id: 'cs_test_2', currency: 'usd', payment_status: 'paid', amount_total: 9900, payment_link: 'plink_upgrade', created: 20 },
      { payment_status: 'unpaid', amount_total: 9900, payment_link: 'plink_upgrade', created: 30 },
    ],
    subscriptions: [
      {
        id: 'sub_test_1', status: 'active',
        items: { data: [{ id: 'si_test_1', quantity: 1, price: { currency: 'usd', unit_amount: 2000, recurring: { interval: 'month', interval_count: 1 } } }] },
      },
    ],
  });

  assert.equal(result.paidCheckouts, 2);
  assert.equal(result.grossRevenueCents, 10400);
  assert.equal(result.monthlyRecurringRevenueCents, 2000);
  assert.equal(result.byOffer.find(item => item.offer === 'website-upgrade').grossRevenueCents, 9900);
  assert.equal(result.byOffer.find(item => item.offer === 'free-page-starter').grossRevenueCents, 500);
});

test('summarizeStripeRevenue does not count arbitrary Stripe client references as autopilot attribution', () => {
  const result = summarizeStripeRevenue({
    sessions: [
      { id: 'cs_test_3', currency: 'usd', payment_status: 'paid', amount_total: 10000, client_reference_id: 'portal-user-public-key', created: 10 },
      { id: 'cs_test_4', currency: 'usd', payment_status: 'paid', amount_total: 500, client_reference_id: 'money-run-2__free-page-starter', created: 20 }
    ]
  });

  assert.equal(result.paidCheckouts, 2);
  assert.equal(result.attributedPaidCheckouts, 1);
  assert.equal(result.unattributedPaidCheckouts, 1);
  assert.equal(result.byOffer.length, 1);
  assert.equal(result.byOffer[0].offer, 'free-page-starter');
});

test('collectStripeRevenueHints reads recent Stripe sessions, links, and subscriptions', async () => {
  const stripeClient = {
    checkout: {
      sessions: {
        async list() {
          return { data: [{ id: 'cs_test_5', currency: 'usd', payment_status: 'paid', amount_total: 9900, payment_link: 'plink_upgrade', created: 20 }], has_more: false };
        },
      },
    },
    paymentLinks: {
      async list() {
        return { data: [{ id: 'plink_upgrade', url: 'https://buy.stripe.com/upgrade', metadata: { offer: 'website-upgrade' } }], has_more: false };
      },
    },
    subscriptions: {
      async list() {
        return { data: [], has_more: false };
      },
    },
  };

  const result = await collectStripeRevenueHints({ stripeClient, limit: 50 });
  assert.equal(result.enabled, true);
  assert.equal(result.sampleLimit, 50);
  assert.equal(result.paidCheckouts, 1);
  assert.equal(result.byOffer[0].offer, 'website-upgrade');
  assert.equal(result.byOffer[0].checkoutUrl, 'https://buy.stripe.com/upgrade');
});

test('checkout retries count once; ambiguous or non-USD rows fail closed', () => {
  const checkout = { id: 'cs_replay', currency: 'usd', payment_status: 'paid', amount_total: 9900 };
  const summary = summarizeStripeRevenue({ sessions: [checkout, { ...checkout }] });
  assert.equal(summary.paidCheckouts, 1);
  assert.equal(summary.grossRevenueCents, 9900);
  assert.equal(summarizeStripeRevenue({ sessions: [checkout, { ...checkout, id: 'cs_second' }] }).paidCheckouts, 2);
  for (const invalid of [
    { ...checkout, amount_total: 100 }, { ...checkout, client_reference_id: 'money-run-1__website-upgrade' },
    { ...checkout, payment_link: 'plink_other' }, { ...checkout, currency: 'jpy' },
    { ...checkout, id: '' }, { ...checkout, amount_total: -1 }, { ...checkout, amount_total: 0.5 },
    { ...checkout, amount_total: null }
  ]) assert.throws(() => summarizeStripeRevenue({ sessions: [checkout, invalid] }));
});

test('subscription snapshots and items deduplicate, but invalid MRR evidence is rejected', () => {
  const item = { id: 'si_1', quantity: 1, price: { currency: 'usd', unit_amount: 2000,
    recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' } } };
  const sub = { id: 'sub_1', status: 'active', items: { data: [item], has_more: false } };
  const summarize = subscriptions => summarizeStripeRevenue({ subscriptions });
  assert.equal(summarize([sub, { ...sub }]).monthlyRecurringRevenueCents, 2000);
  assert.equal(summarize([sub, { ...sub }]).activeSubscribers, 1);
  assert.equal(summarize([{ ...sub, items: { data: [item, { ...item }] } }]).monthlyRecurringRevenueCents, 2000);
  assert.equal(summarize([sub, { ...sub, id: 'sub_2', items: { data: [{ ...item, id: 'si_2' }] } }]).monthlyRecurringRevenueCents, 4000);
  for (const invalid of [
    { ...sub, status: 'past_due' },
    { ...sub, id: '' },
    { ...sub, items: { data: [item], has_more: true } },
    { ...sub, items: { data: [{ ...item, quantity: -1 }] } },
    { ...sub, items: { data: [{ ...item, price: { ...item.price, currency: 'jpy' } }] } },
    { ...sub, items: { data: [{ ...item, price: { ...item.price, recurring: { ...item.price.recurring, usage_type: 'metered' } } }] } },
    { ...sub, id: 'sub_2' },
    { ...sub, items: { data: [{ ...item, price: { ...item.price, unit_amount: 3000 } }] } }
  ]) assert.throws(() => summarize([sub, invalid]));
});

test('conflicting checkout/subscription status and payment link evidence fails closed in either order', () => {
  const checkout = { id: 'cs_conflict', currency: 'usd', payment_status: 'paid', amount_total: 100 };
  const sub = { id: 'sub_conflict', status: 'active', items: { data: [] } };
  const link = { id: 'plink_conflict', url: 'https://example.test', metadata: { offer: 'website-upgrade' } };
  for (const [key, a, b] of [
    ['sessions', checkout, { ...checkout, payment_status: 'unpaid' }],
    ['subscriptions', sub, { ...sub, status: 'canceled' }],
    ['paymentLinks', link, { ...link, metadata: { offer: 'free-page-starter' } }],
    ['paymentLinks', link, { ...link, url: 'https://other.example.test' }]
  ]) {
    assert.throws(() => summarizeStripeRevenue({ [key]: [a, b] }), /Conflicting Stripe/);
    assert.throws(() => summarizeStripeRevenue({ [key]: [b, a] }), /Conflicting Stripe/);
  }
  const result = summarizeStripeRevenue({ paymentLinks: [link, { ...link }],
    sessions: [{ ...checkout, payment_link: link.id }] });
  assert.equal(result.attributedPaidCheckouts, 1);
});

test('checkout and recurring arithmetic fail closed before unsafe integer cents', () => {
  const max = Number.MAX_SAFE_INTEGER;
  const checkout = { id: 'cs_max', currency: 'usd', payment_status: 'paid', amount_total: max };
  const item = { id: 'si_max', quantity: 1, price: { currency: 'usd', unit_amount: max,
    recurring: { interval: 'month', interval_count: 1 } } };
  const smallItem = { ...item, id: 'si_small', price: { ...item.price, unit_amount: 1 } };
  const sub = { id: 'sub_max', status: 'active', items: { data: [item] } };
  assert.equal(summarizeStripeRevenue({ sessions: [checkout] }).grossRevenueCents, max);
  assert.equal(summarizeStripeRevenue({ subscriptions: [sub] }).monthlyRecurringRevenueCents, max);
  assert.throws(() => summarizeStripeRevenue({ sessions: [checkout, { ...checkout, id: 'cs_1', amount_total: 1 }] }), /safe integer/);
  for (const subscriptions of [
    [{ ...sub, items: { data: [item, smallItem] } }],
    [sub, { ...sub, id: 'sub_2', items: { data: [smallItem] } }],
    [{ ...sub, items: { data: [{ ...item, quantity: 2 }] } }],
    [{ ...sub, items: { data: [{ ...item, price: { ...item.price,
      recurring: { interval: 'day', interval_count: 1 } } }] } }]
  ]) assert.throws(() => summarizeStripeRevenue({ subscriptions }), /safe integer/);
});

test('revenue collection rejects incomplete or missing top-level list evidence', async () => {
  const paid = { id: 'cs_page', currency: 'usd', payment_status: 'paid', amount_total: 30000,
    client_reference_id: 'money-page__website-upgrade' };
  const empty = { data: [], has_more: false };
  const pages = { sessions: { data: [paid], has_more: false }, links: empty, subscriptions: empty };
  const mock = (p) => ({
    checkout: { sessions: { list: async () => p.sessions } },
    paymentLinks: { list: async () => p.links },
    subscriptions: { list: async () => p.subscriptions }
  });
  const complete = await collectStripeRevenueHints({ stripeClient: mock(pages) });
  assert.equal(complete.enabled, true);
  assert.equal(complete.grossRevenueCents, 30000);
  assert.equal(complete.byOffer[0].offer, 'website-upgrade');
  for (const key of Object.keys(pages)) {
    for (const page of [
      { ...pages[key], has_more: true },
      { data: pages[key].data },
      { data: null, has_more: false },
      null
    ]) {
      await assert.rejects(collectStripeRevenueHints({ stripeClient: mock({ ...pages, [key]: page }) }),
        /Incomplete Stripe revenue evidence/);
    }
  }
  for (const key of ['paymentLinks', 'subscriptions']) {
    await assert.rejects(collectStripeRevenueHints({ stripeClient: { ...mock(pages), [key]: undefined } }),
      /Incomplete Stripe revenue evidence/);
  }
});

test('bounded Stripe pagination preserves cursors, deduplication and fails closed on exhausted or malformed pages', async () => {
  const paid = id => ({ id, currency: 'usd', payment_status: 'paid', amount_total: 9900,
    payment_link: 'plink_second' });
  const link = { id: 'plink_second', metadata: { offer: 'website-upgrade' } };
  const empty = { data: [], has_more: false };
  const make = (pages, linkPages = [empty], subPages = [empty]) => {
    const calls = { sessions: [], links: [], subscriptions: [] };
    const list = (name, seq) => async params => {
      calls[name].push({ ...params });
      return seq[calls[name].length - 1];
    };
    return { calls, client: {
      checkout: { sessions: { list: list('sessions', pages) } },
      paymentLinks: { list: list('links', linkPages) },
      subscriptions: { list: list('subscriptions', subPages) }
    } };
  };
  const good = make([
    { data: [paid('cs_1')], has_more: true },
    { data: [paid('cs_1'), paid('cs_2')], has_more: false }
  ], [
    { data: [{ id: 'plink_first' }], has_more: true },
    { data: [link], has_more: false }
  ], [
    { data: [{ id: 'sub_first', status: 'canceled' }], has_more: true },
    empty
  ]);
  const result = await collectStripeRevenueHints({ stripeClient: good.client, limit: 10 });
  assert.equal(result.paidCheckouts, 2);
  assert.equal(result.grossRevenueCents, 19800);
  assert.equal(result.byOffer[0].offer, 'website-upgrade');
  assert.deepEqual(good.calls.sessions, [{ limit: 10 }, { limit: 10, starting_after: 'cs_1' }]);
  assert.deepEqual(good.calls.links, [{ limit: 10 }, { limit: 10, starting_after: 'plink_first' }]);
  assert.deepEqual(good.calls.subscriptions, [
    { status: 'all', limit: 10 }, { status: 'all', limit: 10, starting_after: 'sub_first' }
  ]);
  const page = id => ({ data: [paid(id)], has_more: true });
  for (const seq of [
    [page('cs_1'), page('cs_1')],
    [page('cs_1'), page('cs_2'), page('cs_3')],
    [{ data: [], has_more: true }],
    [page('cs_1'), { data: [], has_more: null }],
    [page('cs_1'), { data: [paid('cs_1'), { ...paid('cs_1'), amount_total: 1 }], has_more: false }]
  ]) {
    const bad = make(seq);
    await assert.rejects(collectStripeRevenueHints({ stripeClient: bad.client }));
    assert.equal(bad.calls.sessions.length <= 3, true);
  }
});
