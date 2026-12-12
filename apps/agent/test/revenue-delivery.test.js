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
  } finally { value.close(); }
});

test('sender timeout deterministically records failed without claiming sent', async () => {
  const value = fixture();
  try {
    const result = await deliverProspect(value.db, { prospectId: value.prospect.id, attemptId: 'a2' }, async () => { throw new Error('sender timeout'); });
    assert.equal(result.prospect.state, 'failed');
    assert.match(result.error, /timeout/);
  } finally { value.close(); }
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
    assert.equal(reserveDeliveryAttempt(other, { prospectId: distinct.id, attemptId: 'other-key' }).replayed, false);
  } finally { other.close(); value.close(); }
});
