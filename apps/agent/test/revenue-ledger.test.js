const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createProspect, finishProjection, openLedger, pendingProjections, startRun, finishRun, transitionProspect, importProspectState } = require('../thomas-agent/node/revenue-ledger');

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

test('revenue event replay cannot impersonate a different prospect, state, or event kind', () => withLedger(db => {
  const a = createProspect(db, { name: 'A', contact: 'a@example.invalid' }).prospect;
  const b = createProspect(db, { name: 'B', contact: 'b@example.invalid' }).prospect;
  const input = { prospectId: a.id, toState: 'verified', idempotencyKey: 'receipt:one' };
  const first = transitionProspect(db, input);
  assert.equal(transitionProspect(db, input).event.id, first.event.id);
  for (const changed of [{ prospectId: b.id }, { toState: 'drafted' }, { type: 'other' }]) {
    assert.throws(() => transitionProspect(db, { ...input, ...changed }), /idempotency conflict/);
  }
  assert.throws(() => importProspectState(db, input), /idempotency conflict/);
  const imported = importProspectState(db, { ...input, prospectId: b.id, idempotencyKey: 'receipt:two' });
  assert.equal(importProspectState(db, { ...input, prospectId: b.id, idempotencyKey: 'receipt:two' }).event.id, imported.event.id);
  assert.throws(() => transitionProspect(db, { ...input, prospectId: b.id, idempotencyKey: 'receipt:two' }), /idempotency conflict/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM revenue_events').get().n, 2);
  assert.equal(pendingProjections(db).length, 2);
}));

test('guarded draft transition rejects stale state and conflicting receipt payload without new outbox entries', () => withLedger(db => {
  const sourceUrl = 'https://example.invalid/listing';
  const p = createProspect(db, { name: 'Guarded', sourceUrl }).prospect;
  const draft = { prospectId: p.id, toState: 'drafted', idempotencyKey: 'guarded:draft',
    expectedFromState: 'verified', expectedSourceUrl: sourceUrl, payload: { proposal: 'original' } };
  transitionProspect(db, { prospectId: p.id, toState: 'verified', idempotencyKey: 'guarded:verify' });
  // A separate connection updates the state after the draft's admission.
  const filePath = db.prepare('PRAGMA database_list').all().find(row => row.name === 'main').file;
  const other = openLedger({ filePath });
  try {
    transitionProspect(other, { prospectId: p.id, toState: 'failed', idempotencyKey: 'guarded:failed' });
    assert.throws(() => transitionProspect(db, draft), /expected state changed/);
    assert.equal(pendingProjections(db).length, 2);
    transitionProspect(other, { prospectId: p.id, toState: 'verified', idempotencyKey: 'guarded:reverify' });
    assert.throws(() => transitionProspect(db, { ...draft, expectedSourceUrl: 'https://example.invalid/other' }), /Verified prospect binding/);
    const first = transitionProspect(db, draft);
    assert.equal(transitionProspect(other, draft).event.id, first.event.id);
    assert.throws(() => transitionProspect(other, { ...draft, payload: { proposal: 'replacement' } }), /idempotency conflict/);
    assert.throws(() => transitionProspect(other, { ...draft, idempotencyKey: 'guarded:other-draft' }), /expected state changed/);
    assert.equal(pendingProjections(db).length, 4);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM revenue_events').get().n, 4);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM delivery_attempts').get().n, 0);
  } finally { other.close(); }
}));
