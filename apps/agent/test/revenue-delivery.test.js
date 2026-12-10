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
  return { db, prospect, filePath: path.join(tmp, 'ledger.sqlite'), close: () => { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); } };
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

test('delivery rechecks eligibility after reserving and never calls sender for suppressed prospect', async () => {
  const value = fixture();
  try {
    const { db, prospect } = value;
    // Simulate a competing suppression after reservation INSERT.
    const interleaved = {
      prepare(sql) {
        const statement = db.prepare(sql);
        if (!sql.includes('INSERT INTO delivery_attempts')) return statement;
        return { run(...args) {
          const result = statement.run(...args);
          transitionProspect(db, { prospectId: prospect.id, toState: 'suppressed', idempotencyKey: 'suppress' });
          return result;
        } };
      }
    };
    let calls = 0;
    const send = async () => { calls++; return { acknowledged: true, messageId: 'never' }; };
    const input = { prospectId: prospect.id, attemptId: 'suppression-race' };
    const result = await deliverProspect(interleaved, input, send);
    assert.equal(calls, 0);
    assert.equal(result.prospect.state, 'suppressed');
    assert.equal(result.attempt.status, 'failed');
    assert.match(result.error, /not eligible/);
    const replay = await deliverProspect(db, input, send);
    assert.equal(replay.replayed, true);
    assert.equal(calls, 0);
  } finally { value.close(); }
});


test('distinct attempt keys cannot bypass an in-flight reservation across connections', async () => {
  const value = fixture();
  const second = openLedger({ filePath: value.filePath });
  let resolveSend;
  const pending = new Promise(resolve => { resolveSend = resolve; });
  let calls = 0;
  try {
    const first = deliverProspect(value.db, { prospectId: value.prospect.id, attemptId: 'first' }, async () => {
      calls++;
      return pending;
    });
    try {
      await assert.rejects(deliverProspect(second, { prospectId: value.prospect.id, attemptId: 'second' }, async () => {
        calls++;
        return { acknowledged: true, messageId: 'duplicate', transport: 'test' };
      }), /reconciliation required/);
      assert.equal(calls, 1);
    } finally {
      resolveSend({ acknowledged: true, messageId: 'first-message', transport: 'test' });
      await first;
    }
    assert.equal(second.prepare('SELECT COUNT(*) AS total FROM delivery_attempts').get().total, 1);
    assert.equal(second.prepare('SELECT status FROM delivery_attempts').get().status, 'acknowledged');
  } finally { second.close(); value.close(); }
});

test('new key after a failed ambiguous send requires reconciliation even after requalification', async () => {
  const value = fixture();
  try {
    let calls = 0;
    const send = async () => { calls++; throw new Error('timeout'); };
    await deliverProspect(value.db, { prospectId: value.prospect.id, attemptId: 'ambiguous' }, send);
    transitionProspect(value.db, { prospectId: value.prospect.id, toState: 'eligible', idempotencyKey: 'requalified' });
    await assert.rejects(deliverProspect(value.db, { prospectId: value.prospect.id, attemptId: 'fresh-key' }, send), /reconciliation required/);
    assert.equal(calls, 1);
  } finally { value.close(); }
});


test('bare acknowledgement or missing transport cannot mark a prospect sent', async () => {
  for (const receipt of [{ acknowledged: true }, { acknowledged: true, messageId: 'm1' }, { acknowledged: true, messageId: ' ', transport: 'test' }]) {
    const value = fixture();
    try {
      const result = await deliverProspect(value.db, { prospectId: value.prospect.id, attemptId: 'missing-receipt' }, async () => receipt);
      assert.equal(result.prospect.state, 'failed');
      assert.match(result.error, /reconciliation required/);
      assert.equal(value.db.prepare('SELECT status FROM delivery_attempts').get().status, 'failed');
    } finally { value.close(); }
  }
});
