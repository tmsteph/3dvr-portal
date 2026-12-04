const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createProspect, finishProjection, openLedger, pendingProjections, startRun, finishRun, transitionProspect, importProspectState, findProspectByContact, reserveDeliveryAttempt } = require('../thomas-agent/node/revenue-ledger');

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

test('concurrent workers claim a trigger once and all others receive its durable receipt', async () => {
  const { Worker } = require('node:worker_threads');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-run-race-'));
  const filePath = path.join(tmp, 'ledger.sqlite');
  openLedger({ filePath }).close();
  const gate = new SharedArrayBuffer(4);
  const signal = new Int32Array(gate);
  const workers = [];
  try {
    const results = Array.from({ length: 6 }, (_, i) => new Promise((resolve, reject) => {
      const worker = new Worker(`
        const { parentPort, workerData } = require('node:worker_threads');
        const { openLedger, startRun } = require(workerData.modulePath);
        const db = openLedger({ filePath: workerData.filePath });
        try {
          const gate = new Int32Array(workerData.gate);
          parentPort.postMessage({ ready: true });
          Atomics.wait(gate, 0, 0, 10000);
          if (!Atomics.load(gate, 0)) throw new Error('test barrier timed out');
          parentPort.postMessage({ result: startRun(db, { triggerId: 'cron:race', releaseSha: workerData.releaseSha }) });
        } finally { db.close(); }
      `, { eval: true, workerData: { modulePath: require.resolve('../thomas-agent/node/revenue-ledger'), filePath, gate, releaseSha: 'worker-' + i } });
      workers.push(worker);
      let receipt;
      worker.on('error', reject);
      worker.on('exit', code => {
        if (code !== 0 || !receipt) reject(new Error('Worker exit without receipt: ' + code));
        else resolve(receipt);
      });
      worker.on('message', message => {
        if (message.ready) {
          ready += 1;
          if (ready === 6) { Atomics.store(signal, 0, 1); Atomics.notify(signal, 0); }
        } else if (message.result) receipt = message.result;
      });
    }));
    let ready = 0;
    const receipts = await Promise.all(results);
    const winner = receipts.filter(r => !r.replayed);
    assert.equal(winner.length, 1);
    assert.ok(receipts.every(r => r.run.id === winner[0].run.id && r.run.release_sha === winner[0].run.release_sha));
    const db = openLedger({ filePath });
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM revenue_runs').get().n, 1);
      finishRun(db, { runId: winner[0].run.id, status: 'succeeded', summary: { sends: 0 } });
      const replay = startRun(db, { triggerId: 'cron:race', releaseSha: 'later' });
      assert.equal(replay.replayed, true);
      assert.equal(replay.run.status, 'succeeded');
      assert.equal(replay.run.id, winner[0].run.id);
    } finally { db.close(); }
  } finally {
    Atomics.store(signal, 0, 1);
    Atomics.notify(signal, 0);
    await Promise.all(workers.map(worker => worker.terminate()));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});


test('legacy import cannot overwrite suppression committed immediately before its writer reservation', () => withLedger(db => {
  const prospect = createProspect(db, { name: 'Synthetic import race', contact: 'import-race@example.invalid' }).prospect;
  const filePath = db.prepare('PRAGMA database_list').all().find(row => row.name === 'main').file;
  const other = openLedger({ filePath });
  try {
    let raced = false;
    const connection = {
      prepare: sql => db.prepare(sql),
      exec(sql) {
        if (sql === 'BEGIN IMMEDIATE' && !raced) {
          raced = true;
          transitionProspect(other, { prospectId: prospect.id, toState: 'suppressed', idempotencyKey: 'race:opt-out' });
        }
        return db.exec(sql);
      },
    };
    assert.throws(() => importProspectState(connection, {
      prospectId: prospect.id, toState: 'verified', idempotencyKey: 'race:legacy-verified',
    }), /Cannot import verified over existing suppressed state/);
    assert.equal(raced, true);
    assert.equal(db.prepare('SELECT state FROM prospects WHERE id = ?').get(prospect.id).state, 'suppressed');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM revenue_events').get().n, 1);
    assert.equal(pendingProjections(db).length, 1);
    assert.equal(JSON.parse(pendingProjections(db)[0].payload_json).state, 'suppressed');
    // A rejected import releases the writer reservation.
    other.exec('BEGIN IMMEDIATE; ROLLBACK');
  } finally { other.close(); }
}));

test('concurrent contact discovery returns the existing suppressed prospect without overwriting it', () => withLedger(db => {
  const filePath = db.prepare('PRAGMA database_list').all().find(row => row.name === 'main').file;
  const other = openLedger({ filePath });
  try {
    let winner;
    const connection = {
      prepare(sql) {
        if (sql.includes('INSERT INTO prospects') && !winner) {
          winner = createProspect(other, { name: 'Original', contact: 'race@example.invalid', sourceUrl: 'https://example.invalid/original' }).prospect;
          transitionProspect(other, { prospectId: winner.id, toState: 'suppressed', idempotencyKey: 'race:suppression' });
        }
        return db.prepare(sql);
      },
    };
    const duplicate = createProspect(connection, { name: 'Duplicate', contact: 'RACE@example.invalid', sourceUrl: 'https://example.invalid/duplicate' });
    assert.ok(winner);
    assert.equal(duplicate.created, false);
    assert.equal(duplicate.prospect.id, winner.id);
    assert.equal(duplicate.prospect.state, 'suppressed');
    assert.equal(duplicate.prospect.name, 'Original');
    assert.equal(duplicate.prospect.source_url, 'https://example.invalid/original');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM prospects').get().n, 1);
    assert.equal(pendingProjections(db).length, 1);
    assert.throws(() => createProspect(db, { id: winner.id, contact: 'different@example.invalid' }), /UNIQUE constraint failed/);
  } finally { other.close(); }
}));

test('plain and mailto discovery share one prospect including a historical alias and opt-out', () => withLedger(db => {
  const original = createProspect(db, { contact: 'mailto:legacy@example.invalid' }).prospect;
  // Simulate the key persisted by an earlier release.
  db.prepare('UPDATE prospects SET contact_key = ? WHERE id = ?').run('contact:mailto:legacy@example.invalid', original.id);
  transitionProspect(db, { prospectId: original.id, toState: 'suppressed', idempotencyKey: 'legacy:optout' });
  const alias = createProspect(db, { contact: ' LEGACY@example.invalid ' });
  assert.equal(alias.created, false);
  assert.equal(alias.prospect.id, original.id);
  assert.equal(alias.prospect.state, 'suppressed');
  assert.equal(findProspectByContact(db, 'mailto:legacy@example.invalid').id, original.id);
  const fresh = createProspect(db, { contact: 'mailto:fresh@example.invalid' }).prospect;
  assert.equal(createProspect(db, { contact: 'FRESH@example.invalid' }).prospect.id, fresh.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM prospects').get().n, 2);
}));

test('historical duplicate aliases block lookup, new discovery and delivery without changing either record', () => withLedger(db => {
  const a = createProspect(db, { contact: 'dupe@example.invalid' }).prospect;
  transitionProspect(db, { prospectId: a.id, toState: 'verified', idempotencyKey: 'dupe:verified' });
  transitionProspect(db, { prospectId: a.id, toState: 'eligible', idempotencyKey: 'dupe:eligible' });
  const b = createProspect(db, { contact: 'old@example.invalid' }).prospect;
  db.prepare('UPDATE prospects SET contact_key = ?, contact = ? WHERE id = ?').run('contact:mailto:dupe@example.invalid', 'mailto:dupe@example.invalid', b.id);
  transitionProspect(db, { prospectId: b.id, toState: 'suppressed', idempotencyKey: 'dupe:optout' });
  assert.throws(() => findProspectByContact(db, 'dupe@example.invalid'), /Ambiguous prospect contact/);
  assert.throws(() => createProspect(db, { contact: 'mailto:dupe@example.invalid' }), /Ambiguous prospect contact/);
  assert.throws(() => reserveDeliveryAttempt(db, { prospectId: a.id, attemptId: 'dupe:send' }), /Ambiguous prospect contact/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM delivery_attempts').get().n, 0);
  assert.equal(db.prepare('SELECT state FROM prospects WHERE id = ?').get(b.id).state, 'suppressed');
  assert.equal(db.prepare('SELECT state FROM prospects WHERE id = ?').get(a.id).state, 'eligible');
  db.exec('BEGIN IMMEDIATE; ROLLBACK');
}));
