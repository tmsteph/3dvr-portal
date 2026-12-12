const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createProspect, finishProjection, getProspect, importProspectState, openLedger, pendingProjections, reserveDeliveryAttempt, startRun, finishRun, transitionProspect } = require('../thomas-agent/node/revenue-ledger');

function withLedger(fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-ledger-'));
  const db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
  try { fn(db, path.join(tmp, 'ledger.sqlite')); } finally { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
}

test('ledger deduplicates prospects and idempotent transitions', () => withLedger((db) => {
  const first = createProspect(db, { name: 'Acme', contact: 'mailto:info@acme.test', sourceUrl: 'https://acme.test' });
  const second = createProspect(db, { name: 'Acme again', contact: 'mailto:info@acme.test' });
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  const verified = transitionProspect(db, { prospectId: first.prospect.id, toState: 'verified', idempotencyKey: 'verify:acme' });
  const replay = transitionProspect(db, { prospectId: first.prospect.id, toState: 'verified', idempotencyKey: 'verify:acme' });
  assert.equal(verified.prospect.state, 'verified');
  assert.equal(replay.replayed, true);
}));

test('state transitions atomically queue idempotent CRM projections', () => withLedger((db) => {
  const prospect = createProspect(db, { name: 'Acme', contact: 'info@acme.test' }).prospect;
  transitionProspect(db, { prospectId: prospect.id, toState: 'verified', idempotencyKey: 'verify:projection' });
  const queued = pendingProjections(db);
  assert.equal(queued.length, 1);
  assert.equal(JSON.parse(queued[0].payload_json).state, 'verified');
  assert.equal(finishProjection(db, { id: queued[0].id, status: 'failed', error: 'timeout' }).attempts, 1);
  assert.equal(finishProjection(db, { id: queued[0].id, status: 'succeeded' }).attempts, 2);
  assert.equal(pendingProjections(db).length, 0);
}));

test('ledger prevents invalid send transitions and records one run per trigger', () => withLedger((db) => {
  const prospect = createProspect(db, { name: 'Acme', contact: 'mailto:info@acme.test' }).prospect;
  assert.throws(() => transitionProspect(db, { prospectId: prospect.id, toState: 'sent', idempotencyKey: 'send:acme' }), /Invalid transition/);
  const run = startRun(db, { triggerId: 'cron:123', releaseSha: 'abc123' });
  assert.equal(startRun(db, { triggerId: 'cron:123', releaseSha: 'abc123' }).replayed, true);
  assert.equal(finishRun(db, { runId: run.run.id, status: 'succeeded', summary: { sends: 0 } }).status, 'succeeded');
}));

test('prospect creation deduplicates bare email and mailto in both directions', () => withLedger((db) => {
  for (const [firstContact, secondContact] of [
    ['mailto:First@example.test', 'first@example.test'],
    ['second@example.test', 'MAILTO:SECOND@example.test']
  ]) {
    const first = createProspect(db, { name: 'Synthetic prospect', contact: firstContact });
    const alias = createProspect(db, { name: 'Synthetic rediscovery', contact: secondContact });
    assert.equal(first.created, true);
    assert.equal(alias.created, false);
    assert.equal(alias.prospect.id, first.prospect.id);
    assert.equal(alias.prospect.contact_key, first.prospect.contact_key);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM prospects').get().total, 2);
  assert.equal(createProspect(db, { name: 'Distinct synthetic', contact: 'other@example.test' }).created, true);
}));

test('revenue replay keys bind to prospect, target and event type without extra projections', () => withLedger((db) => {
  const a = createProspect(db, { name: 'A', contact: 'a@example.test' }).prospect;
  const b = createProspect(db, { name: 'B', contact: 'b@example.test' }).prospect;
  const input = { prospectId: a.id, toState: 'verified', idempotencyKey: 'shared-event' };
  const first = transitionProspect(db, input);
  assert.equal(transitionProspect(db, input).event.id, first.event.id);
  for (const change of [{ prospectId: b.id }, { toState: 'eligible' }, { type: 'other' }]) {
    assert.throws(() => transitionProspect(db, { ...input, ...change }), /idempotency key conflict/);
  }
  assert.throws(() => importProspectState(db, input), /idempotency key conflict/);
  const imported = { prospectId: b.id, toState: 'verified', idempotencyKey: 'import-event' };
  const backfill = importProspectState(db, imported);
  assert.equal(importProspectState(db, imported).event.id, backfill.event.id);
  assert.throws(() => importProspectState(db, { ...imported, prospectId: a.id }), /idempotency key conflict/);
  assert.throws(() => importProspectState(db, { ...imported, toState: 'sent' }), /idempotency key conflict/);
  assert.throws(() => transitionProspect(db, imported), /idempotency key conflict/);
  assert.equal(getProspect(db, a.id).state, 'verified');
  assert.equal(getProspect(db, b.id).state, 'verified');
  assert.equal(pendingProjections(db).length, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM revenue_events').get().total, 2);
}));

test('delivery attempt replay cannot be attributed to another prospect', () => withLedger((db) => {
  const a = createProspect(db, { name: 'A', contact: 'a@example.test' }).prospect;
  const b = createProspect(db, { name: 'B', contact: 'b@example.test' }).prospect;
  transitionProspect(db, { prospectId: a.id, toState: 'verified', idempotencyKey: 'attempt-a-v' });
  transitionProspect(db, { prospectId: a.id, toState: 'eligible', idempotencyKey: 'attempt-a-e' });
  const input = { prospectId: a.id, attemptId: 'shared-attempt' };
  const first = reserveDeliveryAttempt(db, input);
  assert.equal(reserveDeliveryAttempt(db, input).attempt.id, first.attempt.id);
  assert.throws(() => reserveDeliveryAttempt(db, { ...input, prospectId: b.id }), /Delivery attempt key conflict/);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM delivery_attempts').get().total, 1);
  assert.equal(getProspect(db, b.id).state, 'prospect');
}));


test('stale transition and import cannot overwrite a concurrent suppression', () => withLedger((db, filePath) => {
  const other = openLedger({ filePath });
  try {
    for (const [name, write] of [['transition', transitionProspect], ['import', importProspectState]]) {
      const prospect = createProspect(db, { name, contact: name + '@example.test' }).prospect;
      // Force a real second-connection write between the first connection's
      // state read and its transaction. No timing or scheduling assumptions.
      let interleaved = false;
      const stale = {
        prepare: db.prepare.bind(db),
        exec(sql) {
          if (sql === 'BEGIN IMMEDIATE' && !interleaved) {
            interleaved = true;
            transitionProspect(other, {
              prospectId: prospect.id, toState: 'suppressed', idempotencyKey: name + ':suppress'
            });
          }
          return db.exec(sql);
        }
      };
      assert.throws(() => write(stale, {
        prospectId: prospect.id, toState: 'verified', idempotencyKey: name + ':stale'
      }), /Prospect state changed concurrently/);
      assert.equal(interleaved, true);
      assert.equal(getProspect(db, prospect.id).state, 'suppressed');
      assert.equal(db.prepare('SELECT COUNT(*) AS total FROM revenue_events WHERE prospect_id = ?').get(prospect.id).total, 1);
      assert.equal(db.prepare('SELECT COUNT(*) AS total FROM projection_outbox WHERE prospect_id = ?').get(prospect.id).total, 1);
    }
  } finally { other.close(); }
}));
