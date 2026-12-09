const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createProspect, finishProjection, openLedger, pendingProjections, startRun, finishRun, transitionProspect, importProspectState, reserveDeliveryAttempt, finishDeliveryAttempt } = require('../thomas-agent/node/revenue-ledger');

function withLedger(fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-ledger-'));
  const db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
  try { fn(db); } finally { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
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

test('revenue and delivery replay keys cannot cross prospect boundaries', () => withLedger((db) => {
  const a = createProspect(db, { name: 'A', contact: 'a@example.test' }).prospect;
  const b = createProspect(db, { name: 'B', contact: 'b@example.test' }).prospect;
  const transition = { prospectId: a.id, toState: 'verified', idempotencyKey: 'verify:shared' };
  transitionProspect(db, transition);
  assert.equal(transitionProspect(db, transition).replayed, true);
  assert.throws(() => transitionProspect(db, { ...transition, prospectId: b.id }), /belongs to another prospect/);
  const imported = { prospectId: a.id, toState: 'verified', idempotencyKey: 'verify:shared' };
  assert.throws(() => importProspectState(db, { ...imported, prospectId: b.id }), /belongs to another prospect/);
  const third = createProspect(db, { name: 'C', contact: 'c@example.test' }).prospect;
  const legacy = { prospectId: third.id, toState: 'verified', idempotencyKey: 'legacy:shared' };
  importProspectState(db, legacy);
  assert.equal(importProspectState(db, legacy).replayed, true);
  assert.throws(() => importProspectState(db, { ...legacy, prospectId: b.id }), /belongs to another prospect/);
  reserveDeliveryAttempt(db, { prospectId: a.id, attemptId: 'delivery:shared' });
  finishDeliveryAttempt(db, { attemptId: 'delivery:shared', status: 'acknowledged', messageId: 'fixture-message' });
  assert.equal(reserveDeliveryAttempt(db, { prospectId: a.id, attemptId: 'delivery:shared' }).replayed, true);
  assert.throws(() => reserveDeliveryAttempt(db, { prospectId: b.id, attemptId: 'delivery:shared' }), /belongs to another prospect/);
  assert.equal(db.prepare('SELECT state FROM prospects WHERE id = ?').get(b.id).state, 'prospect');
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM delivery_attempts').get().total, 1);
}));

test('stale state reads cannot overwrite suppression or enqueue a stale CRM event', () => {
  for (const apply of [transitionProspect, importProspectState]) {
    withLedger((db) => {
      const p = createProspect(db, { name: 'Acme', contact: 'a@example.test' }).prospect;
      // Deterministically interleave a committed competing write between the
      // stale read and BEGIN IMMEDIATE, without relying on thread timing.
      const interleaved = {
        prepare: db.prepare.bind(db),
        exec(sql) {
          if (sql === 'BEGIN IMMEDIATE') {
            transitionProspect(db, { prospectId: p.id, toState: 'suppressed', idempotencyKey: 'suppress' });
          }
          return db.exec(sql);
        }
      };
      assert.throws(() => apply(interleaved, { prospectId: p.id, toState: 'verified', idempotencyKey: 'stale' }), /Prospect state changed/);
      assert.equal(db.prepare('SELECT state FROM prospects WHERE id = ?').get(p.id).state, 'suppressed');
      assert.equal(db.prepare('SELECT COUNT(*) AS total FROM revenue_events').get().total, 1);
      assert.equal(pendingProjections(db).length, 1);
      assert.equal(JSON.parse(pendingProjections(db)[0].payload_json).state, 'suppressed');
    });
  }
});


test('email contact forms deduplicate without reviving a suppressed historical prospect', () => withLedger((db) => {
  const bare = createProspect(db, { name: 'Fixture', contact: 'Owner@Example.test' }).prospect;
  assert.equal(createProspect(db, { name: 'Duplicate', contact: 'MAILTO:owner@example.test' }).prospect.id, bare.id);
  transitionProspect(db, { prospectId: bare.id, toState: 'suppressed', idempotencyKey: 'suppress:fixture' });
  // Simulate a legacy row whose key predates normalization.
  db.prepare('UPDATE prospects SET contact_key = ? WHERE id = ?').run('contact:mailto:owner@example.test', bare.id);
  const replay = createProspect(db, { name: 'New discovery', contact: 'owner@example.test' });
  assert.equal(replay.created, false);
  assert.equal(replay.prospect.id, bare.id);
  assert.equal(replay.prospect.state, 'suppressed');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM prospects').get().n, 1);
  const other = createProspect(db, { name: 'Other', contact: 'other@example.test' }).prospect;
  // A pre-existing ambiguous pair must never be silently merged or selected.
  db.prepare('UPDATE prospects SET contact_key = ? WHERE id = ?').run('contact:owner@example.test', other.id);
  assert.throws(() => createProspect(db, { name: 'Ambiguous', contact: 'mailto:owner@example.test' }), /reconciliation required/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM prospects').get().n, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM revenue_events').get().n, 1);
}));

test('a replay key must match the original event type and target state', () => withLedger((db) => {
  const p = createProspect(db, { name: 'Fixture', contact: 'replay@example.test' }).prospect;
  transitionProspect(db, { prospectId: p.id, toState: 'verified', idempotencyKey: 'verify' });
  const draft = { prospectId: p.id, toState: 'drafted', type: 'operator_draft_prepared', idempotencyKey: 'draft:task' };
  const first = transitionProspect(db, draft);
  assert.equal(transitionProspect(db, draft).event.id, first.event.id);
  assert.throws(() => transitionProspect(db, { ...draft, toState: 'eligible' }), /different transition/);
  assert.throws(() => transitionProspect(db, { ...draft, type: 'payment_received' }), /different transition/);
  assert.throws(() => importProspectState(db, draft), /different transition/);
  const q = createProspect(db, { name: 'Legacy fixture', contact: 'legacy-replay@example.test' }).prospect;
  const legacy = { prospectId: q.id, toState: 'verified', idempotencyKey: 'legacy:fixture' };
  const imported = importProspectState(db, legacy);
  assert.equal(importProspectState(db, legacy).event.id, imported.event.id);
  assert.throws(() => importProspectState(db, { ...legacy, toState: 'sent' }), /different transition/);
  assert.throws(() => transitionProspect(db, legacy), /different transition/);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM revenue_events').get().total, 3);
  assert.equal(pendingProjections(db).length, 3);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM delivery_attempts').get().total, 0);
  assert.equal(db.prepare('SELECT state FROM prospects WHERE id = ?').get(p.id).state, 'drafted');
}));

test('replay keys bind nested receipt payloads without depending on object key order', () => withLedger((db) => {
  const p = createProspect(db, { name: 'Draft fixture', contact: 'payload@example.test' }).prospect;
  transitionProspect(db, { prospectId: p.id, toState: 'verified', idempotencyKey: 'verified' });
  const draft = { prospectId: p.id, toState: 'drafted', type: 'operator_draft_prepared', idempotencyKey: 'draft:fixture',
    payload: { taskId: 'operator-http-fixture', approvalRequired: true, draft: { fingerprint: 'fixture-a', channels: ['email', 'form'] } } };
  const original = transitionProspect(db, draft);
  assert.equal(transitionProspect(db, { ...draft, payload: { draft: { channels: ['email', 'form'], fingerprint: 'fixture-a' }, approvalRequired: true, taskId: 'operator-http-fixture' } }).event.id, original.event.id);
  for (const payload of [
    { ...draft.payload, taskId: 'operator-http-other' },
    { ...draft.payload, approvalRequired: false },
    { ...draft.payload, draft: { ...draft.payload.draft, fingerprint: 'fixture-b' } },
    { ...draft.payload, draft: { ...draft.payload.draft, channels: ['form', 'email'] } },
    undefined,
  ]) assert.throws(() => transitionProspect(db, { ...draft, payload }), /different payload/);
  const q = createProspect(db, { name: 'Legacy fixture', contact: 'import-payload@example.test' }).prospect;
  const legacy = { prospectId: q.id, toState: 'verified', idempotencyKey: 'legacy:payload', payload: { source: 'fixture' } };
  const imported = importProspectState(db, legacy);
  assert.equal(importProspectState(db, legacy).event.id, imported.event.id);
  assert.throws(() => importProspectState(db, { ...legacy, payload: { source: 'other' } }), /different payload/);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM revenue_events').get().total, 3);
  assert.equal(pendingProjections(db).length, 3);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM delivery_attempts').get().total, 0);
  assert.deepEqual(JSON.parse(db.prepare('SELECT payload_json FROM revenue_events WHERE id = ?').get(original.event.id).payload_json), draft.payload);
}));


test('bounded CRM projection batches rotate failures without dropping retries', () => withLedger((db) => {
  const a = createProspect(db, { name: 'Old fixture', contact: 'old@example.invalid' }).prospect;
  const b = createProspect(db, { name: 'New fixture', contact: 'new@example.invalid' }).prospect;
  transitionProspect(db, { prospectId: a.id, toState: 'verified', idempotencyKey: 'rotate:old' });
  transitionProspect(db, { prospectId: b.id, toState: 'verified', idempotencyKey: 'rotate:new' });
  const old = pendingProjections(db).find(row => row.prospect_id === a.id);
  const fresh = pendingProjections(db).find(row => row.prospect_id === b.id);
  const stamp = (id, created, updated) => db.prepare('UPDATE projection_outbox SET created_at = ?, updated_at = ? WHERE id = ?').run(created, updated, id);
  stamp(old.id, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');
  stamp(fresh.id, '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z');
  assert.equal(pendingProjections(db, 1)[0].id, old.id);
  finishProjection(db, { id: old.id, status: 'failed', error: 'fixture timeout' });
  stamp(old.id, '2026-12-01T00:00:00.000Z', '2026-12-03T00:00:00.000Z');
  assert.equal(pendingProjections(db, 1)[0].id, fresh.id);
  finishProjection(db, { id: fresh.id, status: 'succeeded' });
  assert.equal(pendingProjections(db, 1)[0].id, old.id);
  assert.equal(pendingProjections(db, 1)[0].attempts, 1);
  finishProjection(db, { id: old.id, status: 'succeeded' });
  assert.equal(pendingProjections(db).length, 0);
}));

test('successful CRM receipt is terminal even if another worker finishes late', () => withLedger((db) => {
  const p = createProspect(db, { name: 'Fixture', contact: 'terminal@example.invalid' }).prospect;
  transitionProspect(db, { prospectId: p.id, toState: 'verified', idempotencyKey: 'terminal:verify' });
  const id = pendingProjections(db)[0].id;
  assert.equal(finishProjection(db, { id, status: 'failed', error: 'retryable' }).attempts, 1);
  const receipt = finishProjection(db, { id, status: 'succeeded' });
  assert.equal(receipt.attempts, 2);
  assert.deepEqual(finishProjection(db, { id, status: 'failed', error: 'late failure' }), receipt);
  assert.deepEqual(finishProjection(db, { id, status: 'succeeded' }), receipt);
  assert.equal(pendingProjections(db).length, 0);
  assert.throws(() => finishProjection(db, { id: 'absent', status: 'succeeded' }), /Projection does not exist/);
}));
