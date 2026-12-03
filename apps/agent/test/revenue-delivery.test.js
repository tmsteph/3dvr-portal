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
