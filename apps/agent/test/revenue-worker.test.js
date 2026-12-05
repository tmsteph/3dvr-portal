const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run } = require('../thomas-agent/node/revenue-worker');
const { openLedger } = require('../thomas-agent/node/revenue-ledger');

function candidate(filePath) {
  fs.writeFileSync(filePath, JSON.stringify({
    name: 'Acme',
    contact: 'owner@acme.test',
    sourceUrl: 'https://acme.test',
    subject: 'Research question',
    body: 'Commercial message. Postal address: 1 Test St. Reply unsubscribe or stop.',
    attemptId: 'canary-1',
  }));
}

test('worker records one no-send run per trigger', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-worker-'));
  const previous = process.env.THREEDVR_REVENUE_LEDGER_FILE;
  const delivery = process.env.THREEDVR_REVENUE_DELIVERY_ENABLED;
  process.env.THREEDVR_REVENUE_LEDGER_FILE = path.join(tmp, 'ledger.sqlite');
  delete process.env.THREEDVR_REVENUE_DELIVERY_ENABLED;
  try {
    const first = await run('test-trigger');
    const second = await run('test-trigger');
    assert.equal(first.status, 'succeeded');
    assert.equal(first.summary_json.includes('sends'), true);
    assert.equal(second.replayed, true);
  } finally {
    if (previous === undefined) delete process.env.THREEDVR_REVENUE_LEDGER_FILE;
    else process.env.THREEDVR_REVENUE_LEDGER_FILE = previous;
    if (delivery === undefined) delete process.env.THREEDVR_REVENUE_DELIVERY_ENABLED;
    else process.env.THREEDVR_REVENUE_DELIVERY_ENABLED = delivery;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('worker sends one canonical candidate and does not resend it', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-worker-send-'));
  const previous = {
    ledger: process.env.THREEDVR_REVENUE_LEDGER_FILE,
    candidate: process.env.THREEDVR_REVENUE_CANDIDATE_FILE,
    delivery: process.env.THREEDVR_REVENUE_DELIVERY_ENABLED,
  };
  const ledger = path.join(tmp, 'ledger.sqlite');
  const candidateFile = path.join(tmp, 'candidate.json');
  candidate(candidateFile);
  process.env.THREEDVR_REVENUE_LEDGER_FILE = ledger;
  process.env.THREEDVR_REVENUE_CANDIDATE_FILE = candidateFile;
  process.env.THREEDVR_REVENUE_DELIVERY_ENABLED = 'true';
  let calls = 0;
  try {
    const first = await run('send-1', { send: async () => { calls += 1; return { acknowledged: true, messageId: 'm1', transport: 'test' }; } });
    const second = await run('send-2', { send: async () => { calls += 1; return { acknowledged: true, messageId: 'm2', transport: 'test' }; } });
    assert.equal(JSON.parse(first.summary_json).sends, 1);
    assert.equal(JSON.parse(second.summary_json).sends, 0);
    assert.equal(calls, 1);
    const db = openLedger({ filePath: ledger });
    try { assert.equal(db.prepare("SELECT state FROM prospects").get().state, 'sent'); } finally { db.close(); }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      const env = { ledger: 'THREEDVR_REVENUE_LEDGER_FILE', candidate: 'THREEDVR_REVENUE_CANDIDATE_FILE', delivery: 'THREEDVR_REVENUE_DELIVERY_ENABLED' }[key];
      if (value === undefined) delete process.env[env]; else process.env[env] = value;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('worker quarantines uncertain delivery and pauses other sends without blocking no-send maintenance', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-worker-fail-'));
  const previous = {
    ledger: process.env.THREEDVR_REVENUE_LEDGER_FILE,
    candidate: process.env.THREEDVR_REVENUE_CANDIDATE_FILE,
    delivery: process.env.THREEDVR_REVENUE_DELIVERY_ENABLED,
  };
  const candidateFile = path.join(tmp, 'candidate.json');
  candidate(candidateFile);
  process.env.THREEDVR_REVENUE_LEDGER_FILE = path.join(tmp, 'ledger.sqlite');
  process.env.THREEDVR_REVENUE_CANDIDATE_FILE = candidateFile;
  process.env.THREEDVR_REVENUE_DELIVERY_ENABLED = 'true';
  try {
    const result = await run('fail-1', { send: async () => { throw new Error('sender timeout'); } });
    const summary = JSON.parse(result.summary_json);
    assert.equal(result.status, 'failed');
    assert.equal(summary.sends, null);
    assert.equal(summary.delivery.deliveryUncertain, true);
    assert.match(summary.delivery.error, /reconciliation required/);
    const data = JSON.parse(fs.readFileSync(candidateFile, 'utf8'));
    fs.writeFileSync(candidateFile, JSON.stringify({ ...data, name: 'Beta', contact: 'owner@beta.test', attemptId: 'beta' }));
    let calls = 0;
    const options = { send: async () => { calls++; return { acknowledged: true }; } };
    const blocked = await run('other-prospect', options);
    assert.equal(blocked.status, 'failed');
    assert.equal(JSON.parse(blocked.summary_json).delivery.attempted, 0);
    assert.equal(JSON.parse(blocked.summary_json).delivery.deliveryUncertain, true);
    process.env.THREEDVR_REVENUE_DELIVERY_ENABLED = 'false';
    const maintenance = await run('maintenance', options);
    assert.equal(JSON.parse(maintenance.summary_json).delivery.disabled, true);
    assert.equal(calls, 0);
    const db = openLedger({ filePath: process.env.THREEDVR_REVENUE_LEDGER_FILE });
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM delivery_attempts').get().n, 1);
      assert.equal(db.prepare('SELECT status FROM delivery_attempts').get().status, 'in_flight');
    } finally { db.close(); }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      const env = { ledger: 'THREEDVR_REVENUE_LEDGER_FILE', candidate: 'THREEDVR_REVENUE_CANDIDATE_FILE', delivery: 'THREEDVR_REVENUE_DELIVERY_ENABLED' }[key];
      if (value === undefined) delete process.env[env]; else process.env[env] = value;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('worker enforces the default one-send daily quota', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-worker-quota-'));
  const previous = {
    ledger: process.env.THREEDVR_REVENUE_LEDGER_FILE,
    candidate: process.env.THREEDVR_REVENUE_CANDIDATE_FILE,
    delivery: process.env.THREEDVR_REVENUE_DELIVERY_ENABLED,
  };
  const candidateFile = path.join(tmp, 'candidate.json');
  candidate(candidateFile);
  process.env.THREEDVR_REVENUE_LEDGER_FILE = path.join(tmp, 'ledger.sqlite');
  process.env.THREEDVR_REVENUE_CANDIDATE_FILE = candidateFile;
  process.env.THREEDVR_REVENUE_DELIVERY_ENABLED = 'true';
  let calls = 0;
  try {
    await run('quota-1', { send: async () => { calls += 1; return { acknowledged: true }; } });
    const data = JSON.parse(fs.readFileSync(candidateFile, 'utf8'));
    fs.writeFileSync(candidateFile, JSON.stringify({ ...data, name: 'Beta', contact: 'owner@beta.test', sourceUrl: 'https://beta.test', attemptId: 'canary-2' }));
    const second = await run('quota-2', { send: async () => { calls += 1; return { acknowledged: true }; } });
    assert.equal(calls, 1);
    assert.equal(JSON.parse(second.summary_json).delivery.reason, 'quota exhausted');
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      const env = { ledger: 'THREEDVR_REVENUE_LEDGER_FILE', candidate: 'THREEDVR_REVENUE_CANDIDATE_FILE', delivery: 'THREEDVR_REVENUE_DELIVERY_ENABLED' }[key];
      if (value === undefined) delete process.env[env]; else process.env[env] = value;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('caught worker exceptions persist failed receipts and require a fresh trigger', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-worker-exception-'));
  const ledger = path.join(tmp, 'ledger.sqlite');
  const inbox = path.join(tmp, 'inbox.json');
  const candidateFile = path.join(tmp, 'candidate.json');
  const env = {
    THREEDVR_REVENUE_LEDGER_FILE: ledger,
    THREEDVR_INBOX_STATE_FILE: inbox,
    THREEDVR_REVENUE_CANDIDATE_FILE: candidateFile,
    THREEDVR_REVENUE_DELIVERY_ENABLED: 'false',
    THREEDVR_CRM_PROJECTION_ENABLED: 'false',
  };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  let calls = 0;
  const options = { send: async () => { calls += 1; throw new Error('unexpected send'); } };
  try {
    fs.writeFileSync(inbox, 'invalid private input');
    const failed = await run('bad-inbox', options);
    assert.equal(failed.status, 'failed');
    assert.ok(failed.finished_at);
    assert.deepEqual(JSON.parse(failed.summary_json).error, { code: 'unexpected_worker_failure', phase: 'inbox' });
    assert.equal(JSON.parse(failed.summary_json).sends, 0);
    assert.ok(!failed.summary_json.includes('private input'));
    fs.writeFileSync(inbox, '{"messages":{}}');
    const replay = await run('bad-inbox', options);
    assert.equal(replay.replayed, true);
    assert.equal(replay.status, 'failed');
    assert.equal(replay.id, failed.id);
    assert.equal((await run('fixed-inbox', options)).status, 'succeeded');

    process.env.THREEDVR_REVENUE_DELIVERY_ENABLED = 'true';
    fs.writeFileSync(candidateFile, '{');
    const malformed = await run('bad-candidate', options);
    assert.equal(malformed.status, 'failed');
    assert.deepEqual(JSON.parse(malformed.summary_json).error, { code: 'unexpected_worker_failure', phase: 'delivery' });
    assert.equal(JSON.parse(malformed.summary_json).sends, null);
    assert.equal(calls, 0);
    const db = openLedger({ filePath: ledger });
    try {
      assert.equal(db.prepare("SELECT count(*) AS n FROM revenue_runs WHERE status = 'running'").get().n, 0);
      assert.equal(db.prepare("SELECT count(*) AS n FROM revenue_runs WHERE status = 'failed'").get().n, 2);
    } finally { db.close(); }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('hard-killed worker cannot resend an ambiguous delivery with a fresh attempt key', async () => {
  const { spawnSync } = require('node:child_process');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-worker-killed-'));
  const ledger = path.join(tmp, 'ledger.sqlite');
  const candidateFile = path.join(tmp, 'candidate.json');
  const inbox = path.join(tmp, 'inbox.json');
  const env = {
    THREEDVR_REVENUE_LEDGER_FILE: ledger,
    THREEDVR_INBOX_STATE_FILE: inbox,
    THREEDVR_REVENUE_CANDIDATE_FILE: candidateFile,
    THREEDVR_REVENUE_DELIVERY_ENABLED: 'true',
    THREEDVR_CRM_PROJECTION_ENABLED: 'false',
  };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  let calls = 0;
  const options = { send: async () => { calls += 1; throw new Error('unexpected send'); } };
  try {
    candidate(candidateFile);
    fs.writeFileSync(inbox, '{"messages":{}}');
    const worker = require.resolve('../thomas-agent/node/revenue-worker');
    const child = spawnSync(process.execPath, ['-e',
      'require(process.argv[1]).run("killed", {send: async () => { process.kill(process.pid, "SIGKILL"); }}).catch(() => process.exit(2))',
      worker], { env: { ...process.env }, timeout: 10000 });
    assert.equal(child.signal, 'SIGKILL');
    // Invoke the real worker CLI with delivery enabled and a malformed candidate:
    // the diagnostic must not enter the delivery path or finalize the dead run.
    fs.writeFileSync(candidateFile, '{');
    const reportResult = spawnSync(process.execPath, [worker, '--reconcile-report'], {
      env: { ...process.env }, encoding: 'utf8', timeout: 10000,
    });
    assert.equal(reportResult.status, 0, reportResult.stderr);
    const report = JSON.parse(reportResult.stdout);
    assert.equal(report.mode, 'read-only-reconciliation');
    assert.equal(report.running.total, 1);
    assert.equal(report.inFlight.total, 1);
    assert.equal(report.ownershipVerified, false);
    assert.equal(report.transportVerified, false);
    assert.equal(report.sends, null);
    assert.doesNotMatch(reportResult.stdout, /owner@acme|canary-1|Commercial message/);
    candidate(candidateFile);
    const replay = await run('killed', options);
    assert.equal(replay.status, 'running');
    assert.equal(replay.replayed, true);
    const same = await run('same-key', options);
    assert.equal(same.status, 'blocked');
    assert.equal(same.activeRunId, replay.id);
    assert.equal(same.sends, 0);
    const data = JSON.parse(fs.readFileSync(candidateFile, 'utf8'));
    fs.writeFileSync(candidateFile, JSON.stringify({ ...data, attemptId: 'rotated-key' }));
    const rotated = await run('new-key', options);
    assert.equal(rotated.status, 'blocked');
    assert.equal(rotated.activeRunId, replay.id);
    assert.equal(rotated.sends, 0);
    assert.equal(calls, 0);
    const db = openLedger({ filePath: ledger });
    try {
      const attempts = db.prepare('SELECT attempt_key, status FROM delivery_attempts').all();
      assert.equal(attempts.length, 1);
      assert.equal(attempts[0].attempt_key, 'canary-1');
      assert.equal(attempts[0].status, 'in_flight');
    } finally { db.close(); }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('reconciliation report fails closed on a missing ledger and never initializes one', () => {
  const { spawnSync } = require('node:child_process');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-report-missing-'));
  const ledger = path.join(tmp, 'missing', 'ledger.sqlite');
  try {
    const result = spawnSync(process.execPath, [require.resolve('../thomas-agent/node/revenue-worker'), '--reconcile-report'], {
      encoding: 'utf8', timeout: 10000,
      env: { PATH: process.env.PATH || '', THREEDVR_REVENUE_LEDGER_FILE: ledger,
        THREEDVR_REVENUE_DELIVERY_ENABLED: 'true', THREEDVR_CRM_PROJECTION_ENABLED: 'true' },
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Read-only reconciliation report unavailable/);
    assert.equal(fs.existsSync(path.dirname(ledger)), false);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('different triggers cannot enter delivery while a worker owns the ledger', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-worker-exclusive-'));
  const ledger = path.join(tmp, 'ledger.sqlite');
  const candidateFile = path.join(tmp, 'candidate.json');
  const inbox = path.join(tmp, 'inbox.json');
  const env = {
    THREEDVR_REVENUE_LEDGER_FILE: ledger,
    THREEDVR_INBOX_STATE_FILE: inbox,
    THREEDVR_REVENUE_CANDIDATE_FILE: candidateFile,
    THREEDVR_REVENUE_DELIVERY_ENABLED: 'true',
    THREEDVR_CRM_PROJECTION_ENABLED: 'false',
    THREEDVR_REVENUE_DAILY_SEND_LIMIT: '1',
  };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  let calls = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let first;
  try {
    candidate(candidateFile);
    fs.writeFileSync(inbox, '{"messages":{}}');
    first = run('owner', { send: async () => {
      calls += 1;
      await gate;
      return { acknowledged: true, messageId: 'synthetic', transport: 'test' };
    } });
    // run() reaches the awaited injected transport before yielding.
    assert.equal(calls, 1);
    const data = JSON.parse(fs.readFileSync(candidateFile, 'utf8'));
    fs.writeFileSync(candidateFile, JSON.stringify({ ...data, name: 'Beta', contact: 'owner@beta.test', attemptId: 'beta' }));
    const options = { send: async () => { calls += 1; return { acknowledged: true }; } };
    const blocked = await run('competitor', options);
    const replay = await run('owner', options);
    assert.equal(blocked.status, 'blocked');
    assert.equal(blocked.activeRunId, replay.id);
    assert.equal(blocked.sends, 0);
    assert.equal(replay.status, 'running');
    assert.equal(replay.replayed, true);
    assert.equal(calls, 1);
    release();
    assert.equal((await first).status, 'succeeded');
    const retry = await run('competitor', options);
    assert.equal(retry.status, 'succeeded');
    assert.equal(JSON.parse(retry.summary_json).delivery.reason, 'quota exhausted');
    assert.equal(calls, 1);
    const db = openLedger({ filePath: ledger });
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM revenue_runs').get().n, 2);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM delivery_attempts').get().n, 1);
    } finally { db.close(); }
  } finally {
    release();
    if (first) await first.catch(() => {});
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('real worker CLI fails closed on an untrusted candidate even when delivery is enabled', async () => {
  const { spawnSync } = require('node:child_process');
  const { sendCandidate } = require('../thomas-agent/node/revenue-worker');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-worker-approval-'));
  const ledger = path.join(tmp, 'ledger.sqlite');
  const candidateFile = path.join(tmp, 'candidate.json');
  const inbox = path.join(tmp, 'inbox.json');
  try {
    candidate(candidateFile);
    fs.writeFileSync(candidateFile, JSON.stringify({
      ...JSON.parse(fs.readFileSync(candidateFile, 'utf8')),
      approved: true, humanReviewRequired: false, approvedBy: 'owner',
    }));
    fs.writeFileSync(inbox, '{"messages":{}}');
    await assert.rejects(sendCandidate(), /Authenticated human approval required/);
    const result = spawnSync(process.execPath, [require.resolve('../thomas-agent/node/revenue-worker'), 'unapproved'], {
      env: { PATH: process.env.PATH || '', THREEDVR_REVENUE_LEDGER_FILE: ledger,
        THREEDVR_INBOX_STATE_FILE: inbox, THREEDVR_REVENUE_CANDIDATE_FILE: candidateFile,
        THREEDVR_REVENUE_DELIVERY_ENABLED: 'true', THREEDVR_CRM_PROJECTION_ENABLED: 'false' },
      encoding: 'utf8', timeout: 10000,
    });
    assert.equal(result.status, 1, result.stderr);
    const receipt = JSON.parse(result.stdout);
    const summary = JSON.parse(receipt.summary_json);
    assert.equal(receipt.status, 'failed');
    assert.equal(summary.sends, 0);
    assert.equal(summary.delivery.attempted, 0);
    assert.match(summary.delivery.error, /Authenticated human approval required/);
    const db = openLedger({ filePath: ledger });
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM prospects').get().n, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM delivery_attempts').get().n, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM revenue_events').get().n, 0);
    } finally { db.close(); }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});


test('unapproved malformed draft cannot interrupt no-send CRM maintenance', async () => {
  const { createProspect } = require('../thomas-agent/node/revenue-ledger');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-worker-malformed-approval-'));
  const ledger = path.join(tmp, 'ledger.sqlite');
  const candidateFile = path.join(tmp, 'candidate.json');
  const inbox = path.join(tmp, 'inbox.json');
  const env = {
    THREEDVR_REVENUE_LEDGER_FILE: ledger,
    THREEDVR_INBOX_STATE_FILE: inbox,
    THREEDVR_REVENUE_CANDIDATE_FILE: candidateFile,
    THREEDVR_REVENUE_DELIVERY_ENABLED: 'true',
    THREEDVR_CRM_PROJECTION_ENABLED: 'true',
  };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  try {
    fs.writeFileSync(candidateFile, '{');
    fs.writeFileSync(inbox, '{"messages":{}}');
    const db = openLedger({ filePath: ledger });
    try {
      const { prospect } = createProspect(db, { name: 'Existing fixture', contact: 'fixture@example.test',
        sourceUrl: 'https://example.test', campaignId: 'fixture' });
      // Creation alone does not enqueue a projection; a state event does.
      const { transitionProspect, pendingProjections } = require('../thomas-agent/node/revenue-ledger');
      transitionProspect(db, { prospectId: prospect.id, toState: 'verified',
        idempotencyKey: 'malformed-approval-fixture:verified' });
      assert.equal(pendingProjections(db).length, 1);
    } finally { db.close(); }
    let writes = 0;
    const result = await run('malformed-unapproved', { crm: {
      write: async ({ records, touches }) => {
        writes++;
        assert.equal(records.length, 1);
        assert.equal(touches.length, 1);
        return { records: 1, touches: 1, errors: [] };
      },
    } });
    const summary = JSON.parse(result.summary_json);
    assert.equal(result.status, 'failed');
    assert.equal(summary.sends, 0);
    assert.match(summary.delivery.error, /Authenticated human approval required/);
    assert.equal(writes, 1);
    assert.equal(summary.crm.attempted, 1);
    assert.equal(summary.crm.succeeded, 1);
    assert.equal(summary.crm.failed, 0);
    const check = openLedger({ filePath: ledger });
    try {
      assert.equal(check.prepare('SELECT COUNT(*) AS n FROM prospects').get().n, 1);
      assert.equal(check.prepare('SELECT COUNT(*) AS n FROM delivery_attempts').get().n, 0);
    } finally { check.close(); }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('read-only reconciliation reports bounded historical alias pairs without mutating ledger or exposing contacts', () => {
  const { reconciliationReport } = require('../thomas-agent/node/revenue-worker');
  const { createProspect, transitionProspect } = require('../thomas-agent/node/revenue-ledger');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-alias-report-'));
  const filePath = path.join(tmp, 'ledger.sqlite');
  const db = openLedger({ filePath });
  try {
    assert.deepEqual(reconciliationReport(filePath).potentialAliasPairs, { total: 0, rows: [], truncated: false });
    for (let i = 0; i < 101; i++) {
      const suffix = String(i).padStart(3, '0');
      const contact = 'alias-' + suffix + '@example.invalid';
      createProspect(db, { id: 'plain-' + suffix, contact });
      createProspect(db, { id: 'old-' + suffix, contact: 'temp-' + contact });
      db.prepare('UPDATE prospects SET contact_key=?, contact=? WHERE id=?')
        .run('contact:mailto:' + contact, 'mailto:' + contact, 'old-' + suffix);
    }
    createProspect(db, { id: 'unpaired', contact: 'unpaired@example.invalid' });
    transitionProspect(db, { prospectId: 'old-000', toState: 'suppressed', idempotencyKey: 'fixture:opt-out' });
    const snapshot = () => ({
      prospects: db.prepare('SELECT * FROM prospects ORDER BY id').all(),
      events: db.prepare('SELECT * FROM revenue_events ORDER BY id').all(),
      projections: db.prepare('SELECT * FROM projection_outbox ORDER BY id').all(),
      attempts: db.prepare('SELECT * FROM delivery_attempts ORDER BY id').all(),
      runs: db.prepare('SELECT * FROM revenue_runs ORDER BY id').all(),
    });
    const before = snapshot();
    const report = reconciliationReport(filePath);
    assert.equal(report.potentialAliasPairs.total, 101);
    assert.equal(report.potentialAliasPairs.rows.length, 100);
    assert.equal(report.potentialAliasPairs.truncated, true);
    assert.deepEqual({ ...report.potentialAliasPairs.rows[0] }, {
      plain_id: 'plain-000', plain_state: 'prospect', mailto_id: 'old-000', mailto_state: 'suppressed',
    });
    assert.doesNotMatch(JSON.stringify(report), /@example\.invalid|contact:mailto:/);
    assert.equal(report.sends, null);
    assert.deepEqual(reconciliationReport(filePath), report);
    assert.deepEqual(snapshot(), before);
  } finally { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('configured missing or malformed inbox fails before delivery and permits explicit fresh-trigger recovery', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-worker-inbox-shape-'));
  const inbox = path.join(tmp, 'inbox.json');
  const candidateFile = path.join(tmp, 'candidate.json');
  const env = {
    THREEDVR_REVENUE_LEDGER_FILE: path.join(tmp, 'ledger.sqlite'),
    THREEDVR_INBOX_STATE_FILE: inbox,
    THREEDVR_REVENUE_CANDIDATE_FILE: candidateFile,
    THREEDVR_REVENUE_DELIVERY_ENABLED: 'true',
    THREEDVR_CRM_PROJECTION_ENABLED: 'false',
  };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  let calls = 0;
  const options = { send: async () => { calls++; return { acknowledged: true, messageId: 'synthetic', transport: 'test' }; } };
  try {
    candidate(candidateFile);
    const invalid = [undefined, {}, { messages: null }, { messages: [] }, { messages: 'x' }, null, []];
    for (const [index, value] of invalid.entries()) {
      if (value !== undefined) fs.writeFileSync(inbox, JSON.stringify(value));
      const result = await run('invalid-inbox-' + index, options);
      assert.equal(result.status, 'failed');
      const summary = JSON.parse(result.summary_json);
      assert.deepEqual(summary.error, { code: 'unexpected_worker_failure', phase: 'inbox' });
      assert.equal(summary.sends, 0);
      assert.equal(calls, 0);
    }
    fs.writeFileSync(inbox, '{"messages":{}}');
    const replay = await run('invalid-inbox-0', options);
    assert.equal(replay.replayed, true);
    assert.equal(replay.status, 'failed');
    process.env.THREEDVR_REVENUE_DELIVERY_ENABLED = 'false';
    assert.equal((await run('repaired-inbox', options)).status, 'succeeded');
    assert.equal(calls, 0);
    const db = openLedger({ filePath: env.THREEDVR_REVENUE_LEDGER_FILE });
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM delivery_attempts').get().n, 0);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM revenue_runs WHERE status = 'failed'").get().n, invalid.length);
    } finally { db.close(); }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});


test('inbox projection errors block delivery but preserve successful CRM maintenance', async () => {
  const { createProspect, transitionProspect } = require('../thomas-agent/node/revenue-ledger');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-worker-inbox-projection-'));
  const ledger = path.join(tmp, 'ledger.sqlite');
  const inbox = path.join(tmp, 'inbox.json');
  const candidateFile = path.join(tmp, 'candidate.json');
  const env = {
    THREEDVR_REVENUE_LEDGER_FILE: ledger,
    THREEDVR_INBOX_STATE_FILE: inbox,
    THREEDVR_REVENUE_CANDIDATE_FILE: candidateFile,
    THREEDVR_REVENUE_DELIVERY_ENABLED: 'true',
    THREEDVR_CRM_PROJECTION_ENABLED: 'true',
  };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  let sends = 0;
  const records = [];
  const options = {
    send: async () => { sends++; return { acknowledged: true, messageId: 'synthetic', transport: 'test' }; },
    crm: { write: async ({ records: batch }) => {
      records.push(...batch);
      return { records: 1, touches: 1, errors: [] };
    } },
  };
  try {
    candidate(candidateFile);
    const db = openLedger({ filePath: ledger });
    let invalid, suppressed;
    try {
      invalid = createProspect(db, { name: 'Not sent', contact: 'not-sent@example.invalid' }).prospect;
      transitionProspect(db, { prospectId: invalid.id, toState: 'verified', idempotencyKey: 'not-sent-verified' });
      suppressed = createProspect(db, { name: 'Opt out', contact: 'opt-out@example.invalid' }).prospect;
    } finally { db.close(); }
    const good = { fromEmail: 'opt-out@example.invalid', subject: 'Re: inquiry', optOut: true };
    fs.writeFileSync(inbox, JSON.stringify({ messages: {
      'private-message@example.invalid': { fromEmail: 'not-sent@example.invalid', subject: 'Re: inquiry' },
      good,
    } }));
    const result = await run('projection-error', options);
    const summary = JSON.parse(result.summary_json);
    assert.equal(result.status, 'failed');
    assert.deepEqual(summary.inbox.errors, ['inbox_projection_failed']);
    assert.ok(!result.summary_json.includes('private-message@example.invalid'));
    assert.equal(summary.inbox.matched, 1);
    assert.equal(summary.sends, 0);
    assert.equal(summary.delivery.attempted, 0);
    assert.match(summary.delivery.error, /Inbox projection incomplete/);
    assert.equal(sends, 0);
    assert.equal(summary.crm.failed, 0);
    assert.ok(records.some(record => record.canonicalState === 'suppressed'));
    const check = openLedger({ filePath: ledger });
    try {
      assert.equal(check.prepare('SELECT COUNT(*) AS n FROM prospects').get().n, 2);
      assert.equal(check.prepare('SELECT COUNT(*) AS n FROM delivery_attempts').get().n, 0);
      assert.equal(check.prepare('SELECT state FROM prospects WHERE id = ?').get(invalid.id).state, 'verified');
      assert.equal(check.prepare('SELECT state FROM prospects WHERE id = ?').get(suppressed.id).state, 'suppressed');
    } finally { check.close(); }
    fs.writeFileSync(inbox, JSON.stringify({ messages: { good } }));
    assert.equal((await run('projection-error', options)).replayed, true);
    process.env.THREEDVR_REVENUE_DELIVERY_ENABLED = 'false';
    assert.equal((await run('projection-reconciled', options)).status, 'succeeded');
    assert.equal(sends, 0);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
