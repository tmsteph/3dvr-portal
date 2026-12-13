const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createProspect, openLedger, reserveDeliveryAttempt, transitionProspect } = require('../thomas-agent/node/revenue-ledger');
const { deliverProspect } = require('../thomas-agent/node/revenue-delivery');

function fixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-delivery-'));
  const db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
  const prospect = createProspect(db, { name: 'Acme', contact: 'info@acme.test' }).prospect;
  transitionProspect(db, { prospectId: prospect.id, toState: 'verified', idempotencyKey: 'v' });
  transitionProspect(db, { prospectId: prospect.id, toState: 'eligible', idempotencyKey: 'e' });
  return { db, prospect, close: () => { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); } };
}

test('sender acknowledgement is required before sent state', async () => {
  const value = fixture();
  try {
    const result = await deliverProspect(value.db, { prospectId: value.prospect.id, attemptId: 'a1' }, async () => ({ acknowledged: true, messageId: 'm1', transport: 'test' }));
    assert.equal(result.prospect.state, 'sent');
    assert.equal(result.attempt.status, 'acknowledged');
    assert.equal(result.attempt.message_id, 'm1');
  } finally { value.close(); }
});

test('sender exception or missing acknowledgement quarantines delivery across keys and connections', async () => {
  for (const behavior of [
    async () => { throw new Error('sender timeout'); },
    async () => { throw new Error('connection reset'); },
    async () => undefined,
    async () => ({ acknowledged: false }),
  ]) {
    const value = fixture();
    const filePath = value.db.prepare('PRAGMA database_list').all().find(row => row.name === 'main').file;
    const other = openLedger({ filePath });
    try {
      let calls = 0;
      const send = async () => { calls += 1; return behavior(); };
      const input = { prospectId: value.prospect.id, attemptId: 'original' };
      const first = await deliverProspect(value.db, input, send);
      assert.equal(first.prospect.state, 'eligible');
      assert.match(first.error, /ambiguous/);
      for (const attemptId of ['original', 'replacement']) {
        const retry = await deliverProspect(other, { ...input, attemptId }, send);
        assert.equal(retry.replayed, true);
        assert.equal(retry.attempt.attempt_key, 'original');
        assert.match(retry.error, /ambiguous/);
      }
      assert.equal(calls, 1);
      assert.deepEqual(other.prepare('SELECT status FROM delivery_attempts').all().map(row => row.status), ['in_flight']);
      assert.equal(other.prepare("SELECT COUNT(*) AS total FROM revenue_events WHERE type IN ('delivery_acknowledged','delivery_failed')").get().total, 0);
    } finally { other.close(); value.close(); }
  }
});

test('restart with an in-flight attempt quarantines ambiguity without resending', async () => {
  const value = fixture();
  try {
    reserveDeliveryAttempt(value.db, { prospectId: value.prospect.id, attemptId: 'a3' });
    let calls = 0;
    const result = await deliverProspect(value.db, { prospectId: value.prospect.id, attemptId: 'a3' }, async () => {
      calls += 1;
      return { acknowledged: true };
    });
    assert.equal(calls, 0);
    assert.equal(result.prospect.state, 'eligible');
    assert.match(result.error, /ambiguous/);
  } finally { value.close(); }
});

test('incomplete sender acknowledgement cannot mark sent or replay delivery', async () => {
  for (const receipt of [
    { acknowledged: true },
    { acknowledged: true, messageId: '', transport: 'test' },
    { acknowledged: true, messageId: '   ', transport: 'test' },
    { acknowledged: true, messageId: {}, transport: 'test' },
    { acknowledged: true, messageId: 'm1', transport: '' },
    { acknowledged: true, messageId: 'm1', transport: ['test'] },
  ]) {
    const value = fixture();
    try {
      let calls = 0;
      const input = { prospectId: value.prospect.id, attemptId: 'incomplete' };
      const send = async () => { calls += 1; return receipt; };
      const result = await deliverProspect(value.db, input, send);
      assert.equal(result.prospect.state, 'eligible');
      assert.match(result.error, /attributable receipt/);
      assert.equal(value.db.prepare('SELECT status FROM delivery_attempts').get().status, 'in_flight');
      assert.equal(value.db.prepare("SELECT COUNT(*) AS total FROM revenue_events WHERE type = 'delivery_acknowledged'").get().total, 0);
      const replay = await deliverProspect(value.db, input, send);
      assert.equal(replay.replayed, true);
      assert.match(replay.error, /ambiguous/);
      assert.equal(calls, 1);
    } finally { value.close(); }
  }
});

test('ambiguous delivery quarantines different attempt keys across worker connections', async () => {
  const value = fixture();
  const filePath = value.db.prepare('PRAGMA database_list').all().find(row => row.name === 'main').file;
  const other = openLedger({ filePath });
  try {
    let calls = 0;
    const send = async () => { calls += 1; return { acknowledged: true }; };
    const input = { prospectId: value.prospect.id, attemptId: 'original-key' };
    const first = await deliverProspect(value.db, input, send);
    assert.match(first.error, /ambiguous/);
    const second = await deliverProspect(other, { ...input, attemptId: 'new-key' }, send);
    assert.equal(second.replayed, true);
    assert.match(second.error, /ambiguous/);
    assert.equal(second.attempt.attempt_key, 'original-key');
    assert.equal(second.prospect.state, 'eligible');
    assert.equal(calls, 1);
    assert.equal(other.prepare('SELECT COUNT(*) AS total FROM delivery_attempts').get().total, 1);
    const distinct = createProspect(other, { name: 'Other', contact: 'other@example.test' }).prospect;
    transitionProspect(other, { prospectId: distinct.id, toState: 'verified', idempotencyKey: 'distinct-v' });
    transitionProspect(other, { prospectId: distinct.id, toState: 'eligible', idempotencyKey: 'distinct-e' });
    assert.equal(reserveDeliveryAttempt(other, { prospectId: distinct.id, attemptId: 'other-key' }).replayed, false);
  } finally { other.close(); value.close(); }
});

test('new delivery keys cannot dispatch for sent, suppressed or unqualified prospects', async () => {
  const value = fixture();
  const filePath = value.db.prepare('PRAGMA database_list').all().find(row => row.name === 'main').file;
  const other = openLedger({ filePath });
  try {
    let calls = 0;
    const send = async () => { calls += 1; return { acknowledged: true, messageId: 'mock-1', transport: 'test' }; };
    const input = { prospectId: value.prospect.id, attemptId: 'sent-original' };
    assert.equal((await deliverProspect(value.db, input, send)).prospect.state, 'sent');
    assert.equal((await deliverProspect(other, input, send)).replayed, true);
    await assert.rejects(deliverProspect(other, { ...input, attemptId: 'sent-new' }, send), /not eligible/);
    for (const state of ['prospect', 'verified', 'suppressed']) {
      const p = createProspect(other, { name: state, contact: state + '@example.test' }).prospect;
      if (state !== 'prospect') transitionProspect(other, { prospectId: p.id, toState: state, idempotencyKey: state + ':state' });
      await assert.rejects(deliverProspect(value.db, { prospectId: p.id, attemptId: state + ':send' }, send), /not eligible/);
    }
    assert.equal(calls, 1);
    assert.equal(other.prepare('SELECT COUNT(*) AS total FROM delivery_attempts').get().total, 1);
  } finally { other.close(); value.close(); }
});


test('receipt persistence failure rolls back sent state and CRM event, quarantining delivery', async () => {
  const value = fixture();
  try {
    value.db.exec("CREATE TRIGGER fail_receipt BEFORE UPDATE ON delivery_attempts BEGIN SELECT RAISE(ABORT, 'mock receipt storage failure'); END;");
    let calls = 0;
    const send = async () => { calls += 1; return { acknowledged: true, messageId: 'mock-receipt', transport: 'test' }; };
    const input = { prospectId: value.prospect.id, attemptId: 'receipt-failure' };
    const result = await deliverProspect(value.db, input, send);
    assert.match(result.error, /finalization failed/);
    assert.equal(result.prospect.state, 'eligible');
    assert.equal(value.db.prepare("SELECT status FROM delivery_attempts").get().status, 'in_flight');
    assert.equal(value.db.prepare("SELECT COUNT(*) AS total FROM revenue_events WHERE type = 'delivery_acknowledged'").get().total, 0);
    assert.equal(value.db.prepare("SELECT COUNT(*) AS total FROM projection_outbox WHERE json_extract(payload_json, '$.state') = 'sent'").get().total, 0);
    const retry = await deliverProspect(value.db, { ...input, attemptId: 'replacement' }, send);
    assert.equal(retry.replayed, true);
    assert.equal(calls, 1);
  } finally { value.close(); }
});

test('atomic quota includes outstanding reservations across separate worker connections', async () => {
  const value = fixture();
  const filePath = value.db.prepare('PRAGMA database_list').all().find(row => row.name === 'main').file;
  const other = openLedger({ filePath });
  try {
    const p = createProspect(other, { name: 'Beta', contact: 'beta@example.test' }).prospect;
    transitionProspect(other, { prospectId: p.id, toState: 'verified', idempotencyKey: 'beta-v' });
    transitionProspect(other, { prospectId: p.id, toState: 'eligible', idempotencyKey: 'beta-e' });
    const quota = { dailyLimit: 1, campaignLimit: 10 };
    let calls = 0;
    let release;
    const receipt = new Promise(resolve => { release = resolve; });
    const first = deliverProspect(value.db, { prospectId: value.prospect.id, attemptId: 'quota-a', quota }, async () => {
      calls++;
      return receipt;
    });
    try {
      const second = await deliverProspect(other, { prospectId: p.id, attemptId: 'quota-b', quota }, async () => { calls++; return { acknowledged: true, messageId: 'beta', transport: 'test' }; });
      assert.equal(second.blocked, true);
      assert.equal(second.reason, 'quota exhausted');
      assert.equal(calls, 1);
      assert.equal(other.prepare('SELECT COUNT(*) AS total FROM delivery_attempts').get().total, 1);
    } finally {
      release({ acknowledged: true, messageId: 'alpha', transport: 'test' });
      await first;
    }
    const campaign = await deliverProspect(other, { prospectId: p.id, attemptId: 'quota-c', quota: { dailyLimit: 10, campaignLimit: 1 } }, async () => { calls++; });
    assert.equal(campaign.blocked, true);
    assert.equal(calls, 1);
    await assert.rejects(deliverProspect(other, { prospectId: p.id, attemptId: 'quota-invalid', quota: { dailyLimit: NaN, campaignLimit: 10 } }, async () => { calls++; }), /Invalid delivery quota/);
    assert.equal(calls, 1);
  } finally { other.close(); value.close(); }
});
