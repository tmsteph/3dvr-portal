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

test('exceptions and missing acknowledgements retain the reservation without claiming sent', async () => {
  for (const send of [async () => { throw new Error('private sender timeout'); }, async () => undefined, async () => ({ acknowledged: false })]) {
    const value = fixture();
    try {
      const input = { prospectId: value.prospect.id, attemptId: 'a2' };
      const result = await deliverProspect(value.db, input, send);
      assert.equal(result.prospect.state, 'eligible');
      assert.equal(result.deliveryUncertain, true);
      assert.match(result.error, /reconciliation required/);
      assert.doesNotMatch(result.error, /private sender/);
      assert.equal(value.db.prepare('SELECT status FROM delivery_attempts').get().status, 'in_flight');
      let calls = 0;
      const replay = await deliverProspect(value.db, input, async () => { calls++; });
      assert.equal(replay.deliveryUncertain, true);
      assert.equal(replay.replayed, true);
      await assert.rejects(deliverProspect(value.db, { ...input, attemptId: 'new-key' }, async () => { calls++; }), /ambiguous/);
      assert.equal(calls, 0);
    } finally { value.close(); }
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

test('a committed opt-out before reservation prevents invoking the sender', async () => {
  const value = fixture();
  const filePath = value.db.prepare('PRAGMA database_list').all().find(row => row.name === 'main').file;
  const other = openLedger({ filePath });
  try {
    let raced = false;
    const connection = {
      prepare: sql => value.db.prepare(sql),
      exec(sql) {
        if (sql === 'BEGIN IMMEDIATE' && !raced) {
          raced = true;
          transitionProspect(other, { prospectId: value.prospect.id, toState: 'suppressed', idempotencyKey: 'opt-out' });
        }
        return value.db.exec(sql);
      },
    };
    let calls = 0;
    await assert.rejects(deliverProspect(connection, { prospectId: value.prospect.id, attemptId: 'stale' }, async () => {
      calls++;
      return { acknowledged: true };
    }), /not eligible/);
    assert.equal(raced, true);
    assert.equal(calls, 0);
    assert.equal(other.prepare('SELECT state FROM prospects WHERE id = ?').get(value.prospect.id).state, 'suppressed');
    assert.equal(other.prepare('SELECT COUNT(*) AS n FROM delivery_attempts').get().n, 0);
    other.exec('BEGIN IMMEDIATE; ROLLBACK');
  } finally { other.close(); value.close(); }
});

test('a new attempt key cannot send again after acknowledged delivery', async () => {
  const value = fixture();
  try {
    const input = { prospectId: value.prospect.id, attemptId: 'first' };
    let calls = 0;
    const send = async () => { calls++; return { acknowledged: true, messageId: 'fixture', transport: 'test' }; };
    assert.equal((await deliverProspect(value.db, input, send)).prospect.state, 'sent');
    assert.equal((await deliverProspect(value.db, input, send)).replayed, true);
    await assert.rejects(deliverProspect(value.db, { ...input, attemptId: 'second' }, send), /not eligible/);
    assert.equal(calls, 1);
    assert.equal(value.db.prepare('SELECT COUNT(*) AS n FROM delivery_attempts').get().n, 1);
  } finally { value.close(); }
});
