const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createProspect, openLedger, pendingProjections, transitionProspect } = require('../thomas-agent/node/revenue-ledger');
const { projectPendingCrm, recordFor } = require('../thomas-agent/node/revenue-crm-projection');
test('CRM projection retries a timeout and completes idempotently', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-crm-projection-'));
  const db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
  try {
    const prospect = createProspect(db, { name: 'Acme', contact: 'info@acme.test' }).prospect;
    transitionProspect(db, { prospectId: prospect.id, toState: 'verified', idempotencyKey: 'crm-v' });
    const failed = await projectPendingCrm(db, { write: async () => ({ records: 0, touches: 0, errors: ['crm timeout'] }) });
    assert.equal(failed.failed, 1);
    assert.equal(pendingProjections(db)[0].attempts, 1);
    const succeeded = await projectPendingCrm(db, { write: async payload => ({ records: payload.records.length, touches: payload.touches.length, errors: [] }) });
    assert.equal(succeeded.succeeded, 1);
    assert.equal(pendingProjections(db).length, 0);
  } finally { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('CRM projection preserves the legacy stable record identity while waiting quietly after contact', () => {
  const record = recordFor({ id: 'uuid', name: 'Acme', contact: 'mailto:info@acme.test', source_url: 'https://acme.test', state: 'sent', campaign_id: '', created_at: '2026-01-01T00:00:00Z' }, { id: 'event' }, '2026-01-02T00:00:00Z');
  assert.equal(record.id, 'agent-lead-info-acme-test');
  assert.equal(record.status, 'Warm - Waiting');
  assert.equal(record.nextBestAction, 'Wait for reply or a genuinely new material reason to contact. Do not schedule an automatic sales follow-up.');
  assert.equal(record.canonicalState, 'sent');
});

test('CRM projection turns a successful payment receipt into a paid-customer activation record', () => {
  const record = recordFor(
    { id: 'esai', name: 'Esai', contact: 'mailto:gamboaesai@gmail.com', source_url: '', state: 'replied', campaign_id: '', created_at: '2026-08-01T00:00:00Z' },
    { id: 'payment-event', type: 'payment_succeeded', created_at: '2026-08-13T20:00:00Z', payload_json: JSON.stringify({ payment: { amount_cents: 2000, currency: 'usd', paid_at: '2026-08-13T20:00:00Z', recurring_cents: 2000, plan: 'starter', payment_intent_id: 'pi_example', subscription_id: 'sub_example' } }) },
    '2026-08-15T00:00:00Z'
  );
  assert.equal(record.status, 'Paid Customer');
  assert.equal(record.lastPaymentAmountCents, 2000);
  assert.equal(record.lastPaymentAmount, 'USD 20.00');
  assert.equal(record.recurringPlanValueCents, 2000);
  assert.equal(record.billingPlan, 'starter');
  assert.equal(record.stripePaymentIntentId, 'pi_example');
  assert.match(record.nextBestAction, /Activate the customer/);
  assert.match(record.nextBestAction, /Do not schedule a sales follow-up because payment occurred\.$/i);
});

test('remote projection roots do not initialize a local radata store', () => {
  const source = fs.readFileSync(require.resolve('../thomas-agent/node/revenue-crm-projection'), 'utf8');
  assert.match(source, /axe:\s*false/);
  assert.match(source, /rad:\s*false/);
  assert.match(source, /radisk:\s*false/);
  assert.match(source, /stats:\s*false/);
});

test('CRM projection never treats a quote or incomplete payment as paid', () => {
  const prospect = { id: 'synthetic', name: 'Synthetic', contact: 'buyer@example.test', state: 'replied' };
  const receipt = { amount_cents: 150000, currency: 'usd', paid_at: '2026-12-10T00:00:00Z', payment_intent_id: 'pi_fixture' };
  const cases = [
    ['proposal_sent', { amount_cents: 150000 }],
    ['proposal_sent', { payment: receipt }],
    ['payment_succeeded', { amount_total: 150000 }],
    ['payment_succeeded', { payment: { ...receipt, payment_intent_id: '', subscription_id: 'sub_fixture' } }],
    ['payment_succeeded', { payment: { ...receipt, amount_cents: 0 } }],
    ['payment_succeeded', { payment: { ...receipt, amount_cents: '150000' } }],
    ['payment_succeeded', { payment: { ...receipt, paid_at: '' } }],
    ['payment_succeeded', { payment: { ...receipt, paid_at: 'invalid' } }],
    ['payment_succeeded', { payment: { ...receipt, payment_intent_id: {} } }],
    ['payment_succeeded', { payment: { ...receipt, payment_intent_id: ['pi_fixture'] } }],
    ['payment_succeeded', { payment: { ...receipt, payment_intent_id: 123 } }],
    ['payment_succeeded', { payment: { ...receipt, paid_at: ['2026-12-10T00:00:00Z'] } }],
    ['payment_succeeded', { payment: { ...receipt, paid_at: 1 } }],
    ['payment_succeeded', null]
  ];
  for (const [type, payload] of cases) {
    const record = recordFor(prospect, { id: 'event', type, created_at: '2026-12-10T00:00:00Z', payload_json: JSON.stringify(payload) }, '2026-12-10T00:01:00Z');
    assert.equal(record.status, 'Warm - Discovery', type);
    assert.equal(Object.hasOwn(record, 'lastPaymentAmountCents'), false);
    assert.doesNotMatch(record.lastSignal, /Successful payment/);
  }
});

test('revenue outbox stays pending if the real CRM writer receives no positive Gun acknowledgement', async () => {
  const { writeCrmSync } = require('../thomas-agent/node/crm-sync');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-crm-unacked-projection-'));
  const db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
  const rootWithAck = (ack) => ({
    get() { return { put(_record, callback) { callback(ack); } }; }
  });
  try {
    const prospect = createProspect(db, {
      name: 'Synthetic No-Send Prospect',
      contact: 'synthetic@example.test',
      sourceUrl: 'https://example.test'
    }).prospect;
    transitionProspect(db, { prospectId: prospect.id, toState: 'verified', idempotencyKey: 'synthetic-verify' });

    const unacknowledgedRoot = rootWithAck({});
    const writeWithoutReceipt = payload => writeCrmSync(payload, {
      crmRoot: unacknowledgedRoot, touchRoot: unacknowledgedRoot, timeoutMs: 25
    });
    const failed = await projectPendingCrm(db, { write: writeWithoutReceipt });
    assert.equal(failed.succeeded, 0);
    assert.equal(failed.failed, 1);
    assert.equal(pendingProjections(db).length, 1, 'an unacknowledged write must remain retryable');

    const acknowledgedRoot = rootWithAck({ ok: true });
    const accepted = await projectPendingCrm(db, {
      write: payload => writeCrmSync(payload, {
        crmRoot: acknowledgedRoot, touchRoot: acknowledgedRoot, timeoutMs: 25
      })
    });
    assert.equal(accepted.succeeded, 1);
    assert.equal(accepted.failed, 0);
    assert.equal(pendingProjections(db).length, 0);
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});


test('CRM projection rejects incomplete write counts even with no reported errors', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-crm-partial-projection-'));
  const db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
  try {
    const prospect = createProspect(db, { name: 'Synthetic partial receipt', contact: 'partial@example.test' }).prospect;
    transitionProspect(db, { prospectId: prospect.id, toState: 'verified', idempotencyKey: 'partial-verify' });
    for (const response of [undefined, {}, { records: 1, touches: 0, errors: [] }, { records: 0, touches: 1, errors: [] }]) {
      const result = await projectPendingCrm(db, { write: async () => response });
      assert.equal(result.succeeded, 0);
      assert.equal(result.failed, 1);
      assert.equal(pendingProjections(db).length, 1);
    }
    const complete = await projectPendingCrm(db, { write: async () => ({ records: 1, touches: 1, errors: [] }) });
    assert.equal(complete.succeeded, 1);
    assert.equal(pendingProjections(db).length, 0);
  } finally { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('canonical payment history survives sales-event retries and respects opt-out with strict receipt validation', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-crm-paid-history-'));
  const db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
  try {
    const prospect = createProspect(db, { name: 'Synthetic fixture', contact: 'history@example.invalid' }).prospect;
    const first = transitionProspect(db, { prospectId: prospect.id, toState: 'verified', idempotencyKey: 'history-first' }).event;
    assert.equal((await projectPendingCrm(db, { write: async () => ({ errors: ['synthetic timeout'] }) })).failed, 1);
    const payment = { amount_cents: 30000, currency: 'usd', paid_at: '2026-12-10T00:00:00Z', payment_intent_id: 'pi_fixture' };
    transitionProspect(db, { prospectId: prospect.id, toState: 'drafted', type: 'payment_succeeded', idempotencyKey: 'history-paid', payload: { payment } });
    transitionProspect(db, { prospectId: prospect.id, toState: 'eligible', type: 'payment_succeeded', idempotencyKey: 'history-older', payload: { payment: { ...payment, amount_cents: 10000, paid_at: '2026-12-01T00:00:00Z', payment_intent_id: 'pi_older' } } });
    transitionProspect(db, { prospectId: prospect.id, toState: 'sent', type: 'payment_succeeded', idempotencyKey: 'history-invalid', payload: { payment: { ...payment, amount_cents: '90000' } } });
    transitionProspect(db, { prospectId: prospect.id, toState: 'replied', idempotencyKey: 'history-replied' });
    const records = [];
    const writer = async payload => {
      records.push(payload.records[0]);
      return { records: 1, touches: 1, errors: [] };
    };
    const partial = await projectPendingCrm(db, { write: async payload => {
      if (payload.touches[0].id === 'revenue-event-' + first.id) return { errors: ['synthetic retry timeout'] };
      return writer(payload);
    } });
    assert.equal(partial.failed, 1);
    assert.equal(partial.succeeded, 4);
    assert.equal((await projectPendingCrm(db, { write: writer })).succeeded, 1);
    assert.equal(records.length, 5);
    assert.ok(records.every(record => record.status === 'Paid Customer' && record.lastPaymentAmountCents === 30000 && record.nextFollowUp === '' && record.stripePaymentIntentId === 'pi_fixture'));
    transitionProspect(db, { prospectId: prospect.id, toState: 'suppressed', idempotencyKey: 'history-opt-out' });
    assert.equal((await projectPendingCrm(db, { write: writer })).succeeded, 1);
    const suppressed = records.at(-1);
    assert.equal(suppressed.status, 'Closed');
    assert.equal(suppressed.nextBestAction, 'Do not contact.');
    assert.equal(suppressed.lastPaymentAmountCents, 30000);
    assert.equal(suppressed.nextFollowUp, '');
    assert.equal(pendingProjections(db).length, 0);
  } finally { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('CRM payment projection does not coerce malformed recurring plan amounts', () => {
  const prospect = { name: 'Synthetic', contact: 'recurring@example.invalid', state: 'replied' };
  const payment = { amount_cents: 30000, currency: 'usd', paid_at: '2026-12-10T00:00:00Z', payment_intent_id: 'pi_fixture' };
  const cases = [
    [2000, 2000], [0, 0], ['2000', null], [true, null], [false, null],
    [[2000], null], [[], null], [null, null], [-1, null], [1.2, null],
    [Number.MAX_SAFE_INTEGER + 1, null], [undefined, null]
  ];
  for (const [raw, expected] of cases) {
    const record = recordFor(prospect, {
      id: 'fixture', type: 'payment_succeeded',
      payload_json: JSON.stringify({ payment: { ...payment, recurring_cents: raw } })
    }, '2026-12-13T00:00:00Z');
    assert.equal(record.status, 'Paid Customer');
    assert.equal(record.lastPaymentAmountCents, 30000);
    assert.equal(record.recurringPlanValueCents, expected, JSON.stringify(raw));
    assert.equal(record.recurringPlanValue, expected === null ? '' : 'USD ' + (expected / 100).toFixed(2));
  }
});
