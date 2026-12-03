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


test('outbox retry preserves canonical paid history and opt-out, even for an older event', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-crm-paid-retry-'));
  const db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
  try {
    const prospect = createProspect(db, { name: 'Synthetic fixture', contact: 'fixture@example.invalid' }).prospect;
    const old = transitionProspect(db, { prospectId: prospect.id, toState: 'verified', idempotencyKey: 'old' }).event;
    const failed = await projectPendingCrm(db, { write: async () => ({ errors: ['synthetic timeout'] }) });
    assert.equal(failed.failed, 1);
    transitionProspect(db, { prospectId: prospect.id, toState: 'drafted', idempotencyKey: 'paid', type: 'payment_succeeded', payload: { payment: { amount_cents: 30000, currency: 'usd', payment_intent_id: 'pi_fixture' } } });
    let record = {};
    const touches = new Set();
    const writer = async ({ records, touches: batch }) => {
      record = { ...record, ...records[0] };
      for (const touch of batch) touches.add(touch.id);
      return { records: 1, touches: 1, errors: [] };
    };
    const partial = await projectPendingCrm(db, { write: async payload => {
      if (payload.touches[0].id === 'revenue-event-' + old.id) return { errors: ['retry timeout'] };
      return writer(payload);
    } });
    assert.equal(partial.succeeded, 1);
    assert.equal(partial.failed, 1);
    assert.equal(record.status, 'Paid Customer');
    assert.equal(record.lastPaymentAmountCents, 30000);
    const retried = await projectPendingCrm(db, { write: writer });
    assert.equal(retried.succeeded, 1);
    assert.equal(record.status, 'Paid Customer');
    assert.equal(record.lastPaymentAmountCents, 30000);
    assert.equal(record.nextFollowUp, '');
    assert.match(record.nextBestAction, /Do not schedule a sales follow-up/);
    assert.equal(touches.size, 2);
    assert.equal(pendingProjections(db).length, 0);
    transitionProspect(db, { prospectId: prospect.id, toState: 'suppressed', idempotencyKey: 'opt-out' });
    assert.equal((await projectPendingCrm(db, { write: writer })).succeeded, 1);
    assert.equal(record.status, 'Closed');
    assert.equal(record.nextBestAction, 'Do not contact.');
    assert.equal(record.lastPaymentAmountCents, 30000);
    assert.equal(record.nextFollowUp, '');
    assert.equal(touches.size, 3);
  } finally { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('payment-looking payloads are not positive payment evidence without a successful event and positive integer cents', () => {
  const { paymentReceiptFor } = require('../thomas-agent/node/revenue-crm-projection');
  for (const type of ['state_transition', 'payment_failed', 'legacy_import']) {
    assert.equal(paymentReceiptFor({ type, payload_json: JSON.stringify({ payment: { amount_cents: 30000, plan: 'fixture', invoice_id: 'in_fixture' } }) }), null);
  }
  for (const amount of [0, -1, 0.5, null, true, [], 'invalid']) {
    assert.equal(paymentReceiptFor({ type: 'payment_succeeded', payload_json: JSON.stringify({ payment: { amount_cents: amount, plan: 'fixture', invoice_id: 'in_fixture' } }) }), null);
  }
});


test('malformed successful-payment payloads do not poison later CRM projections', () => {
  const { paymentReceiptFor } = require('../thomas-agent/node/revenue-crm-projection');
  for (const payload_json of ['null', '[]', '{}', 'bad', 'true', '42', '"string"', '{"payment":[]}']) {
    assert.equal(paymentReceiptFor({ type: 'payment_succeeded', payload_json }), null);
  }
  assert.equal(paymentReceiptFor({ type: 'payment_succeeded', payload_json: '{"payment":{"amount_cents":30000,"invoice_id":"in_fixture"}}' }).amountCents, 30000);
});


test('a corrupt historical payment row cannot block projection of an older valid payment', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-crm-corrupt-payment-'));
  const db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
  try {
    const prospect = createProspect(db, { name: 'Synthetic corrupt history', contact: 'corrupt@example.invalid' }).prospect;
    const valid = transitionProspect(db, { prospectId: prospect.id, toState: 'verified', idempotencyKey: 'valid-payment', type: 'payment_succeeded', payload: { payment: { amount_cents: 30000, invoice_id: 'in_fixture' } } }).event;
    const corrupt = transitionProspect(db, { prospectId: prospect.id, toState: 'drafted', idempotencyKey: 'corrupt-payment', type: 'payment_succeeded' }).event;
    db.prepare('UPDATE revenue_events SET created_at = ? WHERE id = ?').run('2026-01-01T00:00:00Z', valid.id);
    db.prepare('UPDATE revenue_events SET payload_json = ?, created_at = ? WHERE id = ?').run('null', '2026-01-02T00:00:00Z', corrupt.id);
    const records = [];
    const result = await projectPendingCrm(db, { write: async p => { records.push(...p.records); return { records: 1, touches: 1, errors: [] }; } });
    assert.equal(result.succeeded, 2);
    assert.equal(result.failed, 0);
    assert.equal(pendingProjections(db).length, 0);
    assert.ok(records.every(record => record.status === 'Paid Customer' && record.lastPaymentAmountCents === 30000));
  } finally { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});


test('CRM projection keeps unacknowledged and partial writes pending', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-crm-ack-'));
  const db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
  try {
    const prospect = createProspect(db, { name: 'Synthetic acknowledgement', contact: 'ack@example.invalid' }).prospect;
    transitionProspect(db, { prospectId: prospect.id, toState: 'verified', idempotencyKey: 'ack-test' });
    for (const response of [undefined, {}, { records: 1, touches: 0, errors: [] }, { records: 0, touches: 1, errors: [] }, { records: 1, touches: 1 }, { records: 1, touches: 1, errors: ['timeout'] }]) {
      const result = await projectPendingCrm(db, { write: async () => response });
      assert.equal(result.failed, 1);
      assert.equal(result.succeeded, 0);
      assert.equal(pendingProjections(db).length, 1);
    }
    const result = await projectPendingCrm(db, { write: async () => ({ records: 1, touches: 1, errors: [] }) });
    assert.equal(result.succeeded, 1);
    assert.equal(pendingProjections(db).length, 0);
  } finally { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});


test('positive successful payments require a nonblank receipt reference and preserve invoice evidence', () => {
  const { paymentReceiptFor } = require('../thomas-agent/node/revenue-crm-projection');
  const event = payment => ({ id: 'payment', type: 'payment_succeeded', payload_json: JSON.stringify({ payment: { amount_cents: 30000, ...payment } }) });
  for (const payment of [{}, { invoice_id: '   ' }, { payment_intent_id: true }, { invoice_id: {} }, { paymentIntentId: 42 }]) {
    assert.equal(paymentReceiptFor(event(payment)), null);
  }
  assert.equal(paymentReceiptFor(event({ paymentIntentId: 'pi_fixture' })).paymentIntentId, 'pi_fixture');
  const record = recordFor({ name: 'Fixture', contact: 'receipt@example.invalid', state: 'replied' }, event({ invoiceId: 'in_fixture' }), '2026-12-02T00:00:00Z');
  assert.equal(record.status, 'Paid Customer');
  assert.equal(record.stripeInvoiceId, 'in_fixture');
  assert.equal(record.lastPaymentAmountCents, 30000);
});
