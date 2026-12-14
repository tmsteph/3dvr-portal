import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { createStripeDashboardHandler } from '../api/stripe/[route].js';

function createMockRes() {
  return {
    statusCode: 200,
    body: undefined,
    headers: {},
    ended: false,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    end(payload) {
      this.ended = true;
      if (payload !== undefined) {
        this.body = payload;
      }
      return this;
    },
    setHeader(key, value) {
      this.headers[key] = value;
    }
  };
}

function createDashboardStripeMock() {
  const recentBalanceTransactions = [
    {
      id: 'txn_charge',
      amount: 10000,
      available_on: 1700000600,
      created: 1700000500,
      currency: 'usd',
      description: 'Builder subscription',
      fee: 320,
      net: 9680,
      reporting_category: 'charge',
      status: 'available',
      type: 'charge',
      source: {
        id: 'ch_1',
        object: 'charge',
        customer: { id: 'cus_1', email: 'user@example.com', name: 'Portal User' },
        billing_details: { name: 'Portal User', email: 'user@example.com' },
        payment_method_details: { type: 'card' },
        invoice: 'in_1'
      }
    },
    {
      id: 'txn_payout',
      amount: -7000,
      available_on: 1700000800,
      created: 1700000700,
      currency: 'usd',
      description: 'Payout to bank',
      fee: 0,
      net: -7000,
      reporting_category: 'payout',
      status: 'pending',
      type: 'payout',
      source: {
        id: 'po_1',
        object: 'payout',
        description: 'Payout to bank',
        destination: 'ba_1',
        method: 'standard',
        arrival_date: 1700000900
      }
    },
    {
      id: 'txn_payin',
      amount: 3000,
      available_on: 1700001000,
      created: 1700000950,
      currency: 'usd',
      description: 'Manual pay-in',
      fee: 0,
      net: 3000,
      reporting_category: 'topup',
      status: 'available',
      type: 'topup',
      source: {
        id: 'tu_1',
        object: 'topup',
        description: 'Manual pay-in'
      }
    },
    {
      id: 'txn_financing_in',
      amount: 280000,
      available_on: 1700001200,
      created: 1700001100,
      currency: 'usd',
      description: 'Payout of your loan',
      fee: 0,
      net: 280000,
      reporting_category: 'financing_payout',
      status: 'available',
      type: 'financing_payout',
      source: {
        id: 'flxlnpo_test',
        object: 'flex_loan_payout',
        loan: 'flxln_test123',
        description: 'Payout of your loan'
      }
    },
    {
      id: 'txn_financing_out',
      amount: -1200,
      available_on: 1700001300,
      created: 1700001250,
      currency: 'usd',
      description: 'Stripe Capital repayment for flex loan flxln_test123',
      fee: 0,
      net: -1200,
      reporting_category: 'adjustment',
      status: 'available',
      type: 'anticipation_repayment',
      source: 'src_financing_out'
    },
    {
      id: 'txn_paydown_deposit',
      amount: 5000,
      available_on: 1700001400,
      created: 1700001350,
      currency: 'usd',
      description: 'External transfer to paydown financing balance',
      fee: 0,
      net: 5000,
      reporting_category: 'financing_paydown',
      status: 'available',
      type: 'financing_paydown',
      source: {
        id: 'pndngpd_test',
        object: 'pending_paydown'
      }
    }
  ];

  return {
    invoices: {
      list: mock.fn(() => ({
        autoPagingToArray: async () => ([
          {
            customer: { id: 'cus_1', email: 'user@example.com', name: 'Portal User' },
            currency: 'usd',
            amount_paid: 500,
            created: 1700000000
          },
          {
            customer: { id: 'cus_1', email: 'USER@example.com', name: 'Portal User' },
            currency: 'usd',
            amount_paid: 700,
            created: 1700000300
          }
        ])
      }))
    },
    charges: {
      list: mock.fn(() => ({
        autoPagingToArray: async () => ([
          {
            id: 'ch_thomas_gmail',
            amount: 1000,
            amount_captured: 1000,
            amount_refunded: 0,
            captured: true,
            paid: true,
            status: 'succeeded',
            currency: 'usd',
            created: 1764000000,
            billing_details: { email: 'tmsteph1290@gmail.com', name: 'Thomas M Stephens Jr.' },
            customer: {
              id: 'cus_thomas',
              email: 'tmsteph1290@gmail.com',
              metadata: { billing_email: 'thomas.michael.stephens@outlook.com', portal_alias: 'tmsteph@3dvr' }
            }
          },
          {
            id: 'ch_thomas_outlook',
            amount: 500,
            amount_captured: 500,
            amount_refunded: 0,
            captured: true,
            paid: true,
            status: 'succeeded',
            currency: 'usd',
            created: 1764100000,
            billing_details: { email: 'thomas.michael.stephens@outlook.com', name: 'Thomas Stephens' },
            customer: null
          },
          {
            id: 'ch_brenda',
            amount: 2000,
            amount_captured: 2000,
            amount_refunded: 0,
            captured: true,
            paid: true,
            status: 'succeeded',
            currency: 'usd',
            created: 1764200000,
            billing_details: { email: 'brenda@example.com', name: 'Brenda Stephens' },
            customer: { id: 'cus_brenda', email: 'brenda@example.com', metadata: {} }
          },
          {
            id: 'ch_failed',
            amount: 9000,
            amount_captured: 0,
            amount_refunded: 0,
            captured: false,
            paid: false,
            status: 'failed',
            currency: 'usd',
            created: 1764300000,
            billing_details: { email: 'failed@example.com', name: 'Failed Payment' },
            customer: null
          }
        ])
      }))
    },
    subscriptions: {
      list: mock.fn(() => ({
        autoPagingToArray: async () => ([
          {
            id: 'sub_1',
            items: {
              data: [
                {
                  quantity: 1,
                  price: {
                    currency: 'usd',
                    unit_amount: 5000,
                    recurring: { interval: 'month', interval_count: 1 },
                    metadata: { plan: 'builder' }
                  }
                }
              ]
            }
          },
          {
            id: 'sub_2',
            items: {
              data: [
                {
                  quantity: 1,
                  price: {
                    currency: 'usd',
                    unit_amount: 240000,
                    recurring: { interval: 'year', interval_count: 1 },
                    metadata: { plan: 'embedded' }
                  }
                }
              ]
            }
          }
        ])
      }))
    },
    balance: {
      retrieve: mock.fn(async () => ({
        available: [{ amount: 1200, currency: 'usd' }],
        pending: [{ amount: 300, currency: 'usd' }]
      }))
    },
    events: {
      list: mock.fn(async ({ limit }) => ({
        data: [
          {
            id: 'evt_1',
            type: 'customer.subscription.updated',
            created: 1700000400,
            api_version: '2023-10-16',
            pending_webhooks: 1,
            request: { id: 'req_1' },
            data: { object: { object: 'subscription' } },
            requestedLimit: limit
          }
        ]
      }))
    },
    balanceTransactions: {
      list: mock.fn(({ expand } = {}) => ({
        autoPagingToArray: async ({ limit }) => {
          const records = Array.isArray(expand) && expand.includes('data.source')
            ? recentBalanceTransactions
            : recentBalanceTransactions;
          return records.slice(0, limit);
        }
      }))
    }
  };
}

test('stripe dashboard route serves customer summaries', async () => {
  const handler = createStripeDashboardHandler({
    stripeClient: createDashboardStripeMock()
  });
  const req = { method: 'GET', query: { route: 'customers' } };
  const res = createMockRes();

  await handler(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.count, 1);
  assert.deepEqual(res.body.currencyTotals, { USD: 1200 });
  assert.equal(res.body.customers[0].email, 'user@example.com');
  assert.deepEqual(res.body.customers[0].customerIds, ['cus_1']);
});

test('stripe dashboard route merges explicitly linked customer email identities', async () => {
  const stripeClient = {
    invoices: {
      list: mock.fn(() => ({
        autoPagingToArray: async () => ([
          {
            customer: {
              id: 'cus_gmail',
              email: 'tmsteph1290@gmail.com',
              name: 'Thomas Stephens',
              metadata: {
                billing_email: 'thomas.michael.stephens@outlook.com',
                portal_alias: 'tmsteph@3dvr'
              }
            },
            currency: 'usd',
            amount_paid: 500,
            created: 1700000000
          },
          {
            customer: {
              id: 'cus_outlook',
              email: 'thomas.michael.stephens@outlook.com',
              name: 'Thomas Stephens',
              metadata: { portal_alias: 'tmsteph@3dvr' }
            },
            currency: 'usd',
            amount_paid: 700,
            created: 1700000300
          },
          {
            customer: { id: 'cus_old_gmail', email: 'tmsteph1290@gmail.com', name: 'Thomas Stephens', metadata: {} },
            currency: 'usd',
            amount_paid: 300,
            created: 1699999000
          }
        ])
      }))
    }
  };
  const handler = createStripeDashboardHandler({ stripeClient });
  const req = { method: 'GET', query: { route: 'customers' } };
  const res = createMockRes();

  await handler(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.count, 1);
  assert.deepEqual(res.body.currencyTotals, { USD: 1500 });
  assert.equal(res.body.customers[0].aggregateKey, 'tmsteph@3dvr');
  assert.deepEqual(res.body.customers[0].customerIds, ['cus_gmail', 'cus_old_gmail', 'cus_outlook']);
  assert.deepEqual(res.body.customers[0].emails, ['thomas.michael.stephens@outlook.com', 'tmsteph1290@gmail.com']);
  assert.deepEqual(res.body.customers[0].portalAliases, ['tmsteph@3dvr']);
});


test('stripe dashboard route serves the successful payment contribution ledger', async () => {
  const stripeClient = createDashboardStripeMock();
  const handler = createStripeDashboardHandler({ stripeClient });
  const req = { method: 'GET', query: { route: 'contributions' } };
  const res = createMockRes();

  await handler(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.count, 2);
  assert.equal(res.body.successfulPaymentCount, 3);
  assert.equal(res.body.totalCents, 3500);
  assert.equal(res.body.startAt, '2025-11-19T22:22:50.000Z');
  const thomas = res.body.contributors.find(row => row.name === 'Thomas Stephens');
  assert.ok(thomas);
  assert.equal(thomas.amountCents, 1500);
  assert.equal(thomas.paymentCount, 2);
  assert.deepEqual(thomas.emails, ['thomas.michael.stephens@outlook.com', 'tmsteph1290@gmail.com']);
  assert.deepEqual(thomas.portalAliases, ['tmsteph@3dvr']);
  assert.equal(stripeClient.charges.list.mock.calls.length, 1);
  assert.deepEqual(stripeClient.charges.list.mock.calls[0].arguments[0].expand, ['data.customer']);
});

test('stripe dashboard route serves balance metrics', async () => {
  const stripeClient = createDashboardStripeMock();
  const handler = createStripeDashboardHandler({ stripeClient });
  const req = { method: 'GET', query: { route: 'metrics' } };
  const res = createMockRes();

  await handler(req, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.available, { USD: 1200 });
  assert.deepEqual(res.body.pending, { USD: 300 });
  assert.equal(res.body.activeSubscribers, 2);
  assert.deepEqual(res.body.recurringRevenue, { USD: 25000 });
  assert.deepEqual(res.body.planCounts, { builder: 1, embedded: 1 });
  assert.equal(stripeClient.subscriptions.list.mock.calls.length, 1);
});

test('stripe dashboard route serves event summaries and preserves the requested limit', async () => {
  const stripeClient = createDashboardStripeMock();
  const handler = createStripeDashboardHandler({ stripeClient });
  const req = { method: 'GET', query: { route: 'events', limit: '8' } };
  const res = createMockRes();

  await handler(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.events.length, 1);
  assert.equal(res.body.events[0].id, 'evt_1');
  assert.equal(stripeClient.events.list.mock.calls[0].arguments[0].limit, 8);
});

test('stripe dashboard route serves Stripe cashflow summaries and counterparties', async () => {
  const stripeClient = createDashboardStripeMock();
  const handler = createStripeDashboardHandler({ stripeClient });
  const req = { method: 'GET', query: { route: 'cashflow', limit: '5' } };
  const res = createMockRes();

  await handler(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.transactions.length, 5);
  assert.equal(res.body.transactions[0].label, 'Portal User');
  assert.equal(res.body.transactions[0].group, 'customer_payment');
  assert.equal(res.body.transactions[1].group, 'payout');
  assert.equal(res.body.transactions[4].group, 'financing');
  assert.deepEqual(res.body.summary.inflow, { USD: 298000 });
  assert.deepEqual(res.body.summary.outflow, { USD: 8200 });
  assert.deepEqual(res.body.summary.fees, { USD: 320 });
  assert.deepEqual(res.body.summary.net, { USD: 289480 });
  assert.deepEqual(res.body.summary.payouts, { USD: 7000 });
  assert.deepEqual(res.body.summary.payins, { USD: 3000 });
  assert.deepEqual(res.body.summary.financingIn, { USD: 285000 });
  assert.deepEqual(res.body.summary.financingFunding, { USD: 280000 });
  assert.deepEqual(res.body.summary.financingRepayments, { USD: 1200 });
  assert.deepEqual(res.body.summary.financingPaydownDeposits, { USD: 5000 });
  assert.deepEqual(res.body.summary.financingOut, { USD: 1200 });
  assert.equal(stripeClient.balanceTransactions.list.mock.calls.length, 1);
  assert.deepEqual(
    stripeClient.balanceTransactions.list.mock.calls[0].arguments[0].expand,
    ['data.source']
  );
});

test('stripe dashboard route separates funding, repayment, and paydown deposits', async () => {
  const handler = createStripeDashboardHandler({ stripeClient: createDashboardStripeMock() });
  const req = { method: 'GET', query: { route: 'financing' } };
  const res = createMockRes();

  await handler(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.transactionCount, 3);
  assert.deepEqual(res.body.summary.funding, { USD: 280000 });
  assert.deepEqual(res.body.summary.repayments, { USD: 1200 });
  assert.deepEqual(res.body.summary.paydownDeposits, { USD: 5000 });
  assert.equal(res.body.transactions.find(row => row.id === 'txn_financing_in').financingKind, 'funding');
  assert.equal(res.body.transactions.find(row => row.id === 'txn_financing_in').loanId, 'flxln_test123');
  assert.equal(res.body.transactions.find(row => row.id === 'txn_paydown_deposit').financingKind, 'paydown_deposit');
  assert.equal(res.body.transactions.find(row => row.id === 'txn_financing_out').loanId, 'flxln_test123');
});

test('stripe dashboard route rejects unknown endpoints', async () => {
  const handler = createStripeDashboardHandler({
    stripeClient: createDashboardStripeMock()
  });
  const req = { method: 'GET', query: { route: 'missing' } };
  const res = createMockRes();

  await handler(req, res);

  assert.equal(res.statusCode, 404);
  assert.match(res.body.error, /Unknown Stripe endpoint/);
});

test('stripe dashboard route delegates checkout and status subpaths before GET-only dashboard checks', async () => {
  const handler = createStripeDashboardHandler({
    stripeClient: createDashboardStripeMock(),
  });

  const checkoutRes = createMockRes();
  await handler({ method: 'OPTIONS', query: { route: 'checkout' } }, checkoutRes);
  assert.equal(checkoutRes.statusCode, 200);
  assert.equal(checkoutRes.ended, true);

  const statusRes = createMockRes();
  await handler({ method: 'OPTIONS', query: { route: 'status' } }, statusRes);
  assert.equal(statusRes.statusCode, 200);
  assert.equal(statusRes.ended, true);
});


test('explicit Stripe charge category overrides financing words in customer labels', async () => {
  const stripeClient = createDashboardStripeMock();
  const charge = (id, name, description, type = 'charge') => ({
    id, amount: 10000, fee: 300, net: 9700, currency: 'usd',
    type, reporting_category: 'charge', description,
    source: { id: 'ch_' + id, object: 'charge', customer: { name } },
  });
  const rows = [
    charge('txn_capital', 'Example Capital', 'Consulting'),
    charge('txn_loan_service', 'Example Studio', 'Loan calculator integration'),
    charge('txn_payment', 'Example Financing', 'Consulting', 'payment'),
    {
      id: 'txn_funding', amount: 280000, fee: 0, net: 280000,
      currency: 'usd', type: 'financing_payout', reporting_category: 'financing_payout',
      description: 'Payout of your loan',
      source: { id: 'flxlnpo_test', object: 'flex_loan_payout', loan: 'flxln_test' },
    },
  ];
  stripeClient.balanceTransactions.list = mock.fn(() => ({
    autoPagingToArray: async () => rows,
  }));
  const handler = createStripeDashboardHandler({ stripeClient });
  const res = createMockRes();
  await handler({ method: 'GET', query: { route: 'cashflow' } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.transactions.map(row => row.group),
    ['customer_payment', 'customer_payment', 'customer_payment', 'financing']);
  assert.deepEqual(res.body.summary.customerPayments, { USD: 30000 });
  assert.deepEqual(res.body.summary.financingFunding, { USD: 280000 });
  assert.deepEqual(res.body.summary.fees, { USD: 900 });
});


test('cashflow reports gross refunds, signed fee credits and failed-refund reversals', async () => {
  const stripeClient = createDashboardStripeMock();
  const row = (id, amount, fee, reportingCategory, type = reportingCategory, description = 'Synthetic') => ({
    id, amount, fee, net: amount - fee, currency: 'usd', type,
    reporting_category: reportingCategory, description,
    source: { id: 'src_' + id, object: reportingCategory === 'charge' ? 'charge' : 'refund' },
  });
  const charge = row('txn_charge', 10000, 300, 'charge');
  const refund = row('txn_refund', -10000, -100, 'refund', 'refund', 'Example Capital refund');
  const failure = row('txn_failure', 10000, 0, 'refund_failure', 'adjustment');
  const partial = row('txn_partial', -4000, 0, 'partial_capture_reversal', 'refund');
  const cases = [
    [[charge, refund], { customerPayments: { USD: 10000 }, refunds: { USD: 10000 }, fees: { USD: 200 }, net: { USD: -200 } }],
    [[charge, refund, failure], { refunds: {}, net: { USD: 9800 } }],
    [[failure], { refunds: { USD: -10000 } }],
    [[charge, partial], { customerPayments: { USD: 6000 }, refunds: {} }],
    [[refund], { fees: { USD: -100 }, refunds: { USD: 10000 } }],
    [[charge], { customerPayments: { USD: 10000 }, fees: { USD: 300 }, net: { USD: 9700 } }],
  ];
  for (const [rows, expected] of cases) {
    stripeClient.balanceTransactions.list = mock.fn(() => ({
      autoPagingToArray: async () => rows,
    }));
    const handler = createStripeDashboardHandler({ stripeClient });
    const res = createMockRes();
    await handler({ method: 'GET', query: { route: 'cashflow' } }, res);
    assert.equal(res.statusCode, 200);
    for (const [key, value] of Object.entries(expected)) {
      assert.deepEqual(res.body.summary[key], value, key);
    }
  }
});


test('cashflow and financing deduplicate provider IDs using one fetched list', async () => {
  const row = (id, amount, fee, category, extra = {}) => ({
    id, amount, fee, net: amount - fee, currency: 'usd',
    type: category, reporting_category: category, created: 1700000000, ...extra,
  });
  const charge = row('txn_charge', 10000, 300, 'charge');
  const refund = row('txn_refund', -10000, -100, 'refund');
  const funding = row('txn_funding', 280000, 0, 'financing_payout', {
    description: 'Payout of your loan',
    source: { id: 'flxlnpo_test', object: 'flex_loan_payout', loan: 'flxln_test' },
  });
  const repay = row('txn_repay', -1200, 0, 'adjustment', {
    type: 'anticipation_repayment', description: 'loan repayment flxln_test',
  });
  const cases = [
    { rows: [charge, charge, refund], check: body => {
      assert.deepEqual(body.summary.net, { USD: -200 });
      assert.equal(body.summary.transactionCount, 2);
      assert.equal(body.transactions.length, 2);
    }},
    { rows: [charge, refund, refund], check: body => {
      assert.deepEqual(body.summary.net, { USD: -200 });
      assert.deepEqual(body.summary.refunds, { USD: 10000 });
    }},
    { rows: [charge, { ...charge, amount: 20000, net: 19700 }], status: 500 },
    { rows: [{ ...charge, id: '' }], status: 500 },
    { rows: [charge, { ...charge, id: 'txn_other' }], check: body => {
      assert.deepEqual(body.summary.net, { USD: 19400 });
    }},
    { rows: [charge, refund], alternateDetail: [funding], check: body => {
      assert.equal(body.transactions[0].id, charge.id);
      assert.deepEqual(body.summary.net, { USD: -200 });
    }},
    { route: 'financing', rows: [funding, funding, repay], check: body => {
      assert.equal(body.transactionCount, 2);
      assert.deepEqual(body.summary.funding, { USD: 280000 });
      assert.equal(body.loans[0].funding, 280000);
      assert.equal(body.loans[0].repayments, 1200);
    }},
    { route: 'financing', rows: [funding, { ...funding, amount: 400000, net: 400000 }], status: 500 },
    { rows: [charge, charge, ...Array.from({ length: 6 }, (_, i) => ({ ...charge, id: 'txn_' + i }))], check: body => {
      assert.equal(body.transactions.length, 5);
      assert.equal(body.summary.transactionCount, 7);
    }},
    { rows: Array.from({ length: 5000 }, () => charge), check: body => {
      assert.equal(body.summary.isTruncated, true);
      assert.equal(body.summary.transactionCount, 1);
    }},
  ];
  for (const fixture of cases) {
    const stripeClient = createDashboardStripeMock();
    stripeClient.balanceTransactions.list = mock.fn(({ limit }) => ({
      autoPagingToArray: async ({ limit: cap }) =>
        (limit === 5 && fixture.alternateDetail ? fixture.alternateDetail : fixture.rows).slice(0, cap),
    }));
    const handler = createStripeDashboardHandler({ stripeClient });
    const res = createMockRes();
    await handler({ method: 'GET', query: { route: fixture.route || 'cashflow', limit: '5' } }, res);
    assert.equal(res.statusCode, fixture.status || 200);
    assert.equal(stripeClient.balanceTransactions.list.mock.calls.length, 1);
    fixture.check?.(res.body);
  }
});

test('cashflow reconciles signed standalone fee debits and reversals without treating fee labels as financing', async () => {
  const row = (id, amount, fee, category = 'fee', description = 'Synthetic fee') => ({
    id, amount, fee, net: amount - fee, currency: 'usd',
    type: category === 'fee' ? 'stripe_fee' : category,
    reporting_category: category, description,
  });
  const debit = row('txn_fee_debit', -500, 0);
  const credit = row('txn_fee_credit', 200, 0);
  const labeled = row('txn_labeled_fee', -500, 0, 'fee', 'Capital account service fee');
  const charge = row('txn_charge', 10000, 300, 'charge');
  const refund = row('txn_refund', -1000, -30, 'refund');
  const cases = [
    [[debit], 500, ['fee']],
    [[credit], -200, ['fee']],
    [[labeled], 500, ['fee']],
    [[charge], 300, ['customer_payment']],
    [[refund], -30, ['refund']],
    [[debit, credit, labeled, charge, refund], 1070, ['fee', 'fee', 'fee', 'customer_payment', 'refund']],
  ];
  for (const [rows, fees, groups] of cases) {
    const stripeClient = createDashboardStripeMock();
    stripeClient.balanceTransactions.list = mock.fn(() => ({
      autoPagingToArray: async () => rows,
    }));
    const handler = createStripeDashboardHandler({ stripeClient });
    const res = createMockRes();
    await handler({ method: 'GET', query: { route: 'cashflow' } }, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.summary.fees, { USD: fees });
    assert.deepEqual(res.body.transactions.map(row => row.group), groups);
    assert.deepEqual(res.body.summary.financingIn, {});
    assert.deepEqual(res.body.summary.financingOut, {});
  }
});
