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

test('CRM outbox remains retryable when the writer acknowledges only part of a projection', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-crm-ack-'));
  const filePath = path.join(tmp, 'ledger.sqlite');
  let db = openLedger({ filePath });
  try {
    const input = { id: 'fixture-provenance-ack', name: 'Synthetic fixture', contact: 'fixture-ack@example.invalid' };
    const prospect = createProspect(db, input).prospect;
    const transition = { prospectId: prospect.id, toState: 'verified', idempotencyKey: 'fixture-ack-verified' };
    const { event } = transitionProspect(db, transition);
    for (const response of [undefined, { records: 0, touches: 0, errors: [] }, { records: 1, touches: 0, errors: [] }]) {
      const result = await projectPendingCrm(db, { write: async () => response });
      assert.equal(result.succeeded, 0);
      assert.equal(result.failed, 1);
      assert.equal(pendingProjections(db).length, 1);
    }
    db.close();
    db = openLedger({ filePath });
    assert.equal(pendingProjections(db)[0].event_id, event.id);
    assert.equal(pendingProjections(db)[0].attempts, 3);
    assert.equal(createProspect(db, input).created, false);
    assert.equal(transitionProspect(db, transition).replayed, true);
    let calls = 0;
    const result = await projectPendingCrm(db, { write: async payload => {
      calls++;
      assert.equal(payload.records[0].canonicalEventId, event.id);
      assert.equal(payload.records[0].status, 'Lead');
      assert.equal(payload.records[0].canonicalState, 'verified');
      assert.equal(payload.touches[0].id, 'revenue-event-' + event.id);
      assert.equal(payload.touches[0].type, 'note');
      return { records: 1, touches: 1, errors: [] };
    } });
    assert.equal(result.succeeded, 1);
    assert.equal(pendingProjections(db).length, 0);
    assert.equal((await projectPendingCrm(db, { write: async () => { calls++; } })).attempted, 0);
    assert.equal(calls, 1);
  } finally { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('CRM projection survives isolated Gun disk readback in a fresh process', { timeout: 30000 }, () => {
  const { spawnSync } = require('node:child_process');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-crm-disk-'));
  const filePath = path.join(tmp, 'ledger.sqlite');
  const storePath = path.join(tmp, 'gun-store');
  const db = openLedger({ filePath });
  let eventId;
  try {
    const prospect = createProspect(db, {
      name: 'Synthetic offline fixture', contact: 'disk-fixture@example.invalid',
    }).prospect;
    eventId = transitionProspect(db, {
      prospectId: prospect.id, toState: 'verified', idempotencyKey: 'offline-disk-verified',
    }).event.id;
  } finally { db.close(); }
  const child = `
    const [mode, gunModule, ledgerModule, projectionModule, ledgerPath, storePath, eventId] = process.argv.slice(1);
    const gunFactory = require(gunModule);
    const gun = gunFactory({
      peers: [], axe: false, multicast: false, ws: false,
      localStorage: false, stats: false, file: storePath,
    });
    const crmRoot = gun.get('3dvr-crm');
    const touchRoot = gun.get('3dvr-portal').get('crm-touch-log');
    const read = node => new Promise(resolve => node.once(resolve));
    (async () => {
      let result;
      if (mode === 'write') {
        const db = require(ledgerModule).openLedger({ filePath: ledgerPath });
        try {
          result = await require(projectionModule).projectPendingCrm(db, {
            writeOptions: { crmRoot, touchRoot, timeoutMs: 4000 },
          });
        } finally { db.close(); }
      } else {
        const [record, touch] = await Promise.all([
          read(crmRoot.get('agent-lead-disk-fixture-example-invalid')),
          read(touchRoot.get('revenue-event-' + eventId)),
        ]);
        result = { record, touch };
      }
      console.log('FIXTURE_RESULT ' + JSON.stringify(result));
      // Gun has background timers. A successful disk acknowledgement precedes exit.
      setTimeout(() => process.exit(0), 250);
    })().catch(error => { console.error(error); process.exit(1); });
  `;
  const run = mode => {
    const result = spawnSync(process.execPath, ['-e', child, mode, require.resolve('gun'),
      require.resolve('../thomas-agent/node/revenue-ledger'),
      require.resolve('../thomas-agent/node/revenue-crm-projection'),
      filePath, storePath, eventId], {
      cwd: tmp, encoding: 'utf8', timeout: 12000, env: { PATH: process.env.PATH || '' },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    const line = result.stdout.split('\n').find(value => value.startsWith('FIXTURE_RESULT '));
    assert.ok(line, result.stdout + result.stderr);
    return JSON.parse(line.slice('FIXTURE_RESULT '.length));
  };
  try {
    const written = run('write');
    assert.deepEqual(written, { attempted: 1, succeeded: 1, failed: 0, errors: [] });
    const { record, touch } = run('read');
    assert.equal(record?.canonicalEventId, eventId);
    assert.equal(record?.status, 'Lead');
    assert.equal(record?.canonicalState, 'verified');
    assert.equal(touch?.recordId, record.id);
    assert.equal(touch?.type, 'note');
    assert.equal(touch?.id, 'revenue-event-' + eventId);
    assert.equal(touch?.touchType, 'state_transition');
    const reopened = openLedger({ filePath });
    try { assert.equal(pendingProjections(reopened).length, 0); } finally { reopened.close(); }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});


test('CRM does not promote quotes, failed payments or unreferenced amounts to paid customers', () => {
  const prospect = { id: 'fixture', name: 'Synthetic', contact: 'fixture@example.invalid', state: 'replied' };
  const payloads = [
    ['state_transition', { amount_cents: 36000, payment_intent_id: 'pi_fixture' }],
    ['payment_failed', { amount_cents: 36000, payment_intent_id: 'pi_fixture' }],
    ['payment_succeeded', { amount_cents: 36000, plan: 'starter' }],
    ['payment_succeeded', { amount_cents: 0, payment_intent_id: 'pi_fixture' }],
    ['payment_succeeded', { amount_cents: 1.5, payment_intent_id: 'pi_fixture' }],
    ['payment_succeeded', { subscription_id: 'sub_fixture', amount_cents: 36000 }],
  ];
  for (const [type, payment] of payloads) {
    const record = recordFor(prospect, { id: 'fixture', type, payload_json: JSON.stringify({ payment }) }, '2026-12-01T00:00:00Z');
    assert.equal(record.status, 'Warm - Discovery', type);
    assert.equal(record.lastPaymentAmountCents, undefined);
  }
  const paid = recordFor(prospect, { id: 'fixture', type: 'payment_succeeded', payload_json: JSON.stringify({ payment: { amount_cents: 36000, invoice_id: 'in_fixture' } }) }, '2026-12-01T00:00:00Z');
  assert.equal(paid.status, 'Paid Customer');
  assert.equal(paid.lastPaymentAmountCents, 36000);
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

test('CRM projection explicitly holds unsent leads for qualification and human approval', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-crm-review-'));
  const db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
  try {
    const prospect = createProspect(db, { name: 'Synthetic review fixture', contact: 'review@example.invalid' }).prospect;
    const event = { id: 'fixture' };
    const initial = recordFor(prospect, event, '2026-12-03T00:00:00Z');
    assert.match(initial.nextBestAction, /Verify public source/);
    assert.equal(initial.nextFollowUp, '');
    for (const [state, expected] of [
      ['verified', /proposal-only draft for human review/],
      ['drafted', /Await human review of the exact recipient and message/],
      ['eligible', /Eligibility is not approval/],
      ['suppressed', /Do not contact/],
    ]) {
      transitionProspect(db, { prospectId: prospect.id, toState: state, idempotencyKey: 'review-' + state });
      const records = [];
      const result = await projectPendingCrm(db, { write: async payload => {
        records.push(...payload.records);
        return { records: 1, touches: 1, errors: [] };
      } });
      assert.equal(result.succeeded, 1);
      assert.equal(result.failed, 0);
      assert.equal(records[0].canonicalState, state);
      assert.match(records[0].nextBestAction, expected);
      assert.equal(records[0].nextFollowUp, '');
      assert.notEqual(records[0].status, 'Warm - Waiting');
    }
  } finally { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('CRM projection persists safe failure codes instead of private writer details', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-crm-private-errors-'));
  const filePath = path.join(tmp, 'ledger.sqlite');
  let db = openLedger({ filePath });
  try {
    const prospect = createProspect(db, { name: 'Synthetic fixture', contact: 'fixture@example.invalid' }).prospect;
    transitionProspect(db, { prospectId: prospect.id, toState: 'verified', idempotencyKey: 'private-error-fixture' });
    const privateMarker = 'private@example.invalid synthetic-token';
    const cases = [
      [async () => { throw new Error(privateMarker); }, 'crm_projection_failed'],
      [async () => ({ records: 0, touches: 0, errors: [privateMarker] }), 'crm_projection_failed'],
      [async () => ({ records: 1, touches: 0, errors: [] }), 'crm_projection_unacknowledged'],
    ];
    for (const [write, code] of cases) {
      const result = await projectPendingCrm(db, { write });
      assert.deepEqual(result, { attempted: 1, succeeded: 0, failed: 1, errors: [code] });
      db.close();
      db = openLedger({ filePath });
      const pending = pendingProjections(db);
      assert.equal(pending.length, 1);
      assert.equal(pending[0].last_error, code);
      assert.ok(!JSON.stringify(pending).includes(privateMarker));
    }
    assert.equal(pendingProjections(db)[0].attempts, 3);
    const result = await projectPendingCrm(db, { write: async () => ({ records: 1, touches: 1, errors: [] }) });
    assert.equal(result.succeeded, 1);
    assert.equal(pendingProjections(db).length, 0);
    const stored = db.prepare('SELECT last_error FROM projection_outbox').get();
    assert.equal(stored.last_error, '');
  } finally { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});
