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
    '2026-08-15T00:00:00Z',
    { verifyPayment: ({ prospect, event, receipt }) => prospect.id === 'esai' && event.id === 'payment-event' && receipt.paymentIntentId === 'pi_example' && receipt.amountCents === 2000 }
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

test('CRM projection cannot interpret a proposal, reply, free order or malformed amount as collected revenue', () => {
  const prospect = { name: 'Fixture', contact: 'mailto:fixture@example.test', state: 'replied' };
  const fixtures = [
    ['proposal_drafted', { amount_cents: 30000 }],
    ['reply_received', { payment: { amount_cents: 30000 } }],
    ['payment_succeeded', { amount_cents: 0, subscription_id: 'sub_test' }],
    ['payment_succeeded', { plan: 'starter' }],
    ['payment_succeeded', { amount_cents: 2.5 }],
    ['payment_succeeded', { amount_cents: true }],
    ['payment_succeeded', { amount_cents: -1, plan: 'starter' }],
  ];
  for (const [type, payload] of fixtures) {
    const event = { type, payload_json: JSON.stringify(payload) };
    if (type === 'payment_succeeded') {
      assert.throws(() => recordFor(prospect, event, '2026-12-06T00:00:00Z', { verifyPayment: () => true }), /verified payment receipt required/);
    } else {
      const record = recordFor(prospect, event, '2026-12-06T00:00:00Z');
      assert.equal(record.status, 'Warm - Discovery', JSON.stringify({ type, payload }));
      assert.equal(Object.hasOwn(record, 'lastPaymentAmountCents'), false);
    }
  }
  const legacy = { type: 'payment_succeeded', payload_json: JSON.stringify({ amount_paid: '30000' }) };
  for (const verifyPayment of [undefined, () => false, () => 'yes', async () => true]) {
    assert.throws(() => recordFor(prospect, legacy, '2026-12-06T00:00:00Z', { verifyPayment }), /verified payment receipt required/);
  }
});

test('CRM projection retains unacknowledged or partial writes for retry and reads back a single record and touch', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-crm-ack-'));
  const db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
  try {
    const input = { name: 'Synthetic prospect', contact: 'mailto:fixture@example.test', sourceUrl: 'https://example.test/provenance/ack' };
    const { prospect } = createProspect(db, input);
    const step = { prospectId: prospect.id, toState: 'verified', idempotencyKey: 'synthetic-provenance-ack' };
    const { event } = transitionProspect(db, step);
    for (const response of [undefined, {}, { records: 0, touches: 0, errors: [] }, { records: 1, touches: 0, errors: [] }, { records: 1, touches: 1 }]) {
      const result = await projectPendingCrm(db, { write: async () => response });
      assert.equal(result.failed, 1);
      assert.equal(result.succeeded, 0);
      assert.equal(pendingProjections(db).length, 1);
    }
    const records = new Map();
    const touches = new Map();
    const root = store => ({ get: id => ({ put: (value, callback) => { store.set(id, structuredClone(value)); callback({ ok: 1 }); } }) });
    const writeOptions = { crmRoot: root(records), touchRoot: root(touches) };
    const result = await projectPendingCrm(db, { writeOptions });
    assert.equal(result.succeeded, 1);
    assert.equal(pendingProjections(db).length, 0);
    const record = records.get('agent-lead-fixture-example-test');
    assert.equal(record.canonicalEventId, event.id);
    assert.equal(record.status, 'Lead');
    assert.equal(record.canonicalState, 'verified');
    assert.equal(Object.hasOwn(record, 'lastPaymentAmountCents'), false);
    assert.equal(touches.get('revenue-event-' + event.id).recordId, record.id);
    assert.equal(createProspect(db, input).created, false);
    assert.equal(transitionProspect(db, step).replayed, true);
    assert.equal((await projectPendingCrm(db, { writeOptions })).attempted, 0);
    assert.equal(records.size, 1);
    assert.equal(touches.size, 1);
  } finally { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('payment projection stays pending without trusted receipt reconciliation and never writes a paid record', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-crm-payment-gate-'));
  const db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
  try {
    const { prospect } = createProspect(db, { name: 'Synthetic', contact: 'payment@example.test' });
    const { event } = transitionProspect(db, {
      prospectId: prospect.id, toState: 'verified', type: 'payment_succeeded',
      idempotencyKey: 'payment:fixture', payload: { amount_cents: 2000, currency: 'usd', payment_intent_id: 'pi_fixture' },
    });
    let writes = 0;
    const write = async payload => {
      writes += 1;
      assert.equal(payload.records[0].status, 'Paid Customer');
      assert.equal(payload.records[0].lastPaymentAmountCents, 2000);
      return { records: 1, touches: 1, errors: [] };
    };
    for (const verifyPayment of [undefined, () => false, () => ({}), async () => true, () => { throw new Error('provider unavailable'); }]) {
      const result = await projectPendingCrm(db, { write, verifyPayment });
      assert.equal(result.failed, 1);
      assert.equal(writes, 0);
      assert.equal(pendingProjections(db).length, 1);
    }
    const verifyPayment = input => input.prospect.id === prospect.id && input.event.id === event.id
      && input.receipt.paymentIntentId === 'pi_fixture' && input.receipt.amountCents === 2000;
    const result = await projectPendingCrm(db, { write, verifyPayment });
    assert.equal(result.succeeded, 1);
    assert.equal(writes, 1);
    assert.equal(pendingProjections(db).length, 0);
    assert.equal((await projectPendingCrm(db, { write, verifyPayment })).attempted, 0);
  } finally { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('draft event touch retains a reported task ID, not a delivery or approval assertion', () => {
  const { touchFor } = require('../thomas-agent/node/revenue-crm-projection');
  const prospect = { name: 'Fixture', contact: 'fixture@example.test' };
  const event = { id: 'event-fixture', type: 'operator_draft_prepared', to_state: 'drafted',
    payload_json: JSON.stringify({ taskId: 'operator-http-synthetic-123', approvalRequired: true,
      approvalVerified: true, body: 'private draft body', sends: 1 }) };
  const good = touchFor(prospect, event, '2026-12-07T00:00:00Z');
  assert.equal(good.reportedOperatorTaskId, 'operator-http-synthetic-123');
  assert.equal(good.canonicalEventId, event.id);
  assert.equal(good.approvalRequired, true);
  assert.equal(good.type, 'note');
  for (const key of ['approvalVerified', 'body', 'sends', 'deliveryStatus']) {
    assert.equal(Object.hasOwn(good, key), false);
  }
  for (const invalid of [
    { ...event, type: 'payment_succeeded' },
    { ...event, to_state: 'eligible' },
    { ...event, payload_json: '{' },
    { ...event, payload_json: JSON.stringify({ taskId: 'operator-http-test', approvalRequired: 'true' }) },
    { ...event, payload_json: JSON.stringify({ taskId: 'operator-http-<bad>', approvalRequired: true }) },
    { ...event, payload_json: JSON.stringify({ taskId: 'operator-http-' + 'a'.repeat(201), approvalRequired: true }) },
  ]) {
    const touch = touchFor(prospect, invalid, '2026-12-07T00:00:00Z');
    assert.equal(Object.hasOwn(touch, 'reportedOperatorTaskId'), false);
    assert.equal(Object.hasOwn(touch, 'approvalRequired'), false);
  }
});


test('verified payments preserve suppression, bounce, and quiet follow-up policy', () => {
  const event = { id: 'fixture-payment', type: 'payment_succeeded',
    payload_json: JSON.stringify({ amount_cents: 60000, payment_intent_id: 'pi_fixture' }) };
  const now = '2026-12-08T00:00:00Z';
  const options = { verifyPayment: () => true };
  for (const [state, status] of [['suppressed', 'Closed'], ['bounced', 'Lost'], ['replied', 'Paid Customer']]) {
    const prospect = { name: 'Fixture', contact: 'fixture@example.invalid', state };
    const record = recordFor(prospect, event, now, options);
    assert.equal(record.status, status);
    assert.equal(record.lastPaymentAmountCents, 60000);
    assert.equal(record.nextFollowUp, '');
    if (state !== 'replied') assert.equal(record.nextBestAction, 'Do not contact.');
    assert.throws(() => recordFor(prospect, event, now, { verifyPayment: () => false }), /verified payment receipt required/);
  }
  const { paymentReceiptFor } = require('../thomas-agent/node/revenue-crm-projection');
  for (const payload_json of ['null', '[]', 'true', '42', '{"payment":[]}']) {
    assert.equal(paymentReceiptFor({ ...event, payload_json }), null);
  }
});

test('historical CRM retries re-verify acknowledged payment history without reviving suppressed contacts', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-crm-paid-history-'));
  const db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
  try {
    const { prospect } = createProspect(db, { name: 'Fixture', contact: 'paid-history@example.invalid' });
    const move = (toState, type, idempotencyKey, payload = {}) =>
      transitionProspect(db, { prospectId: prospect.id, toState, type, idempotencyKey, payload }).event;
    const old = move('verified', 'candidate_verified', 'history-old');
    const paid = move('drafted', 'payment_succeeded', 'history-paid', { amount_cents: 60000, payment_intent_id: 'pi_history' });
    const verifyPayment = ({ prospect: p, event, receipt }) =>
      p.id === prospect.id && event.id === paid.id && receipt.paymentIntentId === 'pi_history' && receipt.amountCents === 60000;
    const records = new Map();
    const touches = new Map();
    let rejectOld = true;
    const write = async ({ records: rs, touches: ts }) => {
      if (rejectOld && ts[0].canonicalEventId === old.id) return { records: 0, touches: 0, errors: ['fixture timeout'] };
      for (const record of rs) records.set(record.id, { ...records.get(record.id), ...record });
      for (const touch of ts) touches.set(touch.id, touch);
      return { records: rs.length, touches: ts.length, errors: [] };
    };
    const first = await projectPendingCrm(db, { write, verifyPayment });
    assert.equal(first.failed, 1);
    assert.equal(first.succeeded, 1);
    assert.equal([...records.values()][0].status, 'Paid Customer');
    rejectOld = false;
    const blocked = await projectPendingCrm(db, { write });
    assert.equal(blocked.failed, 1);
    assert.equal(touches.size, 1);
    assert.equal((await projectPendingCrm(db, { write, verifyPayment })).succeeded, 1);
    const record = [...records.values()][0];
    assert.equal(record.status, 'Paid Customer');
    assert.equal(record.lastPaymentAmountCents, 60000);
    assert.equal(record.canonicalEventId, old.id);
    assert.equal(record.nextFollowUp, '');
    assert.equal(touches.size, 2);
    move('suppressed', 'unsubscribe_received', 'history-optout');
    assert.equal((await projectPendingCrm(db, { write })).succeeded, 1);
    assert.equal([...records.values()][0].status, 'Closed');
    assert.equal([...records.values()][0].lastPaymentAmountCents, 60000);
    assert.equal([...records.values()][0].nextFollowUp, '');
    assert.equal(pendingProjections(db).length, 0);
  } finally { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('an older payment retry cannot replace a newer acknowledged receipt or bypass its own verifier', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-crm-paid-retry-'));
  const db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
  try {
    const { prospect } = createProspect(db, { name: 'Fixture', contact: 'payment-order@example.invalid' });
    const add = (toState, key, amount) => transitionProspect(db, {
      prospectId: prospect.id, toState, type: 'payment_succeeded', idempotencyKey: key,
      payload: { amount_cents: amount, payment_intent_id: key },
    }).event;
    const older = add('verified', 'pi_older', 100);
    const newer = add('drafted', 'pi_newer', 200);
    const verifyPayment = ({ event, receipt }) =>
      (event.id === older.id && receipt.amountCents === 100 && receipt.paymentIntentId === 'pi_older') ||
      (event.id === newer.id && receipt.amountCents === 200 && receipt.paymentIntentId === 'pi_newer');
    let failOlder = true;
    let lastRecord;
    const write = async ({ records, touches }) => {
      if (failOlder && touches[0].canonicalEventId === older.id) return { records: 0, touches: 0, errors: ['fixture timeout'] };
      lastRecord = records[0];
      return { records: 1, touches: 1, errors: [] };
    };
    const first = await projectPendingCrm(db, { write, verifyPayment });
    assert.equal(first.failed, 1);
    assert.equal(first.succeeded, 1);
    assert.equal(lastRecord.stripePaymentIntentId, 'pi_newer');
    failOlder = false;
    const blocked = await projectPendingCrm(db, { write, verifyPayment: input => input.event.id === newer.id && verifyPayment(input) });
    assert.equal(blocked.failed, 1);
    assert.equal((await projectPendingCrm(db, { write, verifyPayment })).succeeded, 1);
    assert.equal(lastRecord.canonicalEventId, older.id);
    assert.equal(lastRecord.stripePaymentIntentId, 'pi_newer');
    assert.equal(lastRecord.lastPaymentAmountCents, 200);
    assert.equal(pendingProjections(db).length, 0);
  } finally { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('empty CRM projection batches never initialize the writer or its transport', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-crm-idle-'));
  const db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
  try {
    const options = {
      get write() { throw new Error('idle writer accessed'); },
      get writeOptions() { throw new Error('idle transport accessed'); },
    };
    assert.deepEqual(await projectPendingCrm(db, options), {
      attempted: 0, succeeded: 0, failed: 0, errors: [],
    });
  } finally { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});


test('colliding legacy CRM identities never project or attach touches, even across bounded batches', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-crm-identity-'));
  const db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
  try {
    const add = (name, contact) => createProspect(db, { name, contact }).prospect;
    const a = add('First fixture', 'a.b@example.invalid');
    const b = add('Second fixture', 'a+b@example.invalid');
    const c = add('Unrelated fixture', 'unrelated@example.invalid');
    assert.notEqual(a.id, b.id);
    const move = (p, key, state = 'verified') => transitionProspect(db, {
      prospectId: p.id, toState: state, idempotencyKey: key
    });
    move(a, 'identity-a');
    // B has no queued event yet. A must still be blocked.
    const payloads = [];
    const write = async payload => {
      payloads.push(payload);
      return { records: 1, touches: 1, errors: [] };
    };
    const first = await projectPendingCrm(db, { write, limit: 1 });
    assert.equal(first.failed, 1);
    assert.match(first.errors[0], /Ambiguous CRM record identity/);
    assert.equal(payloads.length, 0);
    move(b, 'identity-b', 'suppressed');
    const unrelated = move(c, 'identity-c').event;
    const batch = await projectPendingCrm(db, { write });
    assert.equal(batch.failed, 2);
    assert.equal(batch.succeeded, 1);
    assert.equal(payloads.length, 1);
    assert.equal(payloads[0].records[0].id, 'agent-lead-unrelated-example-invalid');
    assert.equal(payloads[0].touches[0].recordId, payloads[0].records[0].id);
    assert.equal(payloads[0].touches[0].canonicalEventId, unrelated.id);
    assert.equal(pendingProjections(db).length, 2);
  } finally { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('a late colliding prospect cannot overwrite a previously acknowledged CRM identity', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-crm-late-identity-'));
  const db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
  try {
    const a = createProspect(db, { name: 'First', contact: 'a-b@example.invalid' }).prospect;
    transitionProspect(db, { prospectId: a.id, toState: 'verified', idempotencyKey: 'first' });
    const payloads = [];
    const write = async payload => {
      payloads.push(payload);
      return { records: 1, touches: 1, errors: [] };
    };
    assert.equal((await projectPendingCrm(db, { write })).succeeded, 1);
    const b = createProspect(db, { name: 'Second', contact: 'a.b@example.invalid' }).prospect;
    transitionProspect(db, { prospectId: b.id, toState: 'verified', idempotencyKey: 'second' });
    assert.equal((await projectPendingCrm(db, { write })).failed, 1);
    assert.equal(payloads.length, 1);
    assert.equal(payloads[0].records[0].name, 'First');
    assert.equal(pendingProjections(db).length, 1);
  } finally { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('CRM identity guard fails closed above its bounded scan capacity', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-crm-identity-bound-'));
  const db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
  try {
    const { prospect } = createProspect(db, { name: 'First', contact: 'first@example.invalid' });
    transitionProspect(db, { prospectId: prospect.id, toState: 'verified', idempotencyKey: 'bound' });
    const insert = db.prepare("INSERT INTO prospects (id, contact_key, name, contact, state, created_at, updated_at) VALUES (?, ?, ?, ?, 'prospect', '', '')");
    db.exec('BEGIN');
    for (let i = 0; i < 4096; i++) {
      const email = 'fixture-' + i + '@example.invalid';
      insert.run('fixture-' + i, 'contact:' + email, 'Fixture ' + i, email);
    }
    db.exec('COMMIT');
    let writes = 0;
    const result = await projectPendingCrm(db, { write: async () => {
      writes++;
      return { records: 1, touches: 1, errors: [] };
    } });
    assert.equal(result.failed, 1);
    assert.match(result.errors[0], /identity scan exceeds safe bound/);
    assert.equal(writes, 0);
    assert.equal(pendingProjections(db).length, 1);
  } finally { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});
