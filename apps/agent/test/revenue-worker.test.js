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
    const first = await run('send-1', { businessTimeZone: 'America/Los_Angeles', clock: () => new Date('2026-12-09T20:00:00Z'), verifyApproval: () => true, verifyQualification: () => true, send: async () => { calls += 1; return { acknowledged: true, messageId: 'm1', transport: 'test' }; } });
    const second = await run('send-2', { businessTimeZone: 'America/Los_Angeles', clock: () => new Date('2026-12-09T20:00:00Z'), verifyApproval: () => true, verifyQualification: () => true, send: async () => { calls += 1; return { acknowledged: true, messageId: 'm2', transport: 'test' }; } });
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

test('worker records sender failure without claiming a send', async () => {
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
    const result = await run('fail-1', { businessTimeZone: 'America/Los_Angeles', clock: () => new Date('2026-12-09T20:00:00Z'), verifyApproval: () => true, verifyQualification: () => true, send: async () => { throw new Error('sender timeout'); } });
    const summary = JSON.parse(result.summary_json);
    assert.equal(result.status, 'failed');
    assert.equal(summary.sends, 0);
    assert.match(summary.delivery.error, /timeout/);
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
    await run('quota-1', { businessTimeZone: 'America/Los_Angeles', clock: () => new Date('2026-12-09T20:00:00Z'), verifyApproval: () => true, verifyQualification: () => true, send: async () => { calls += 1; return { acknowledged: true, messageId: 'quota-message', transport: 'test' }; } });
    const data = JSON.parse(fs.readFileSync(candidateFile, 'utf8'));
    fs.writeFileSync(candidateFile, JSON.stringify({ ...data, name: 'Beta', contact: 'owner@beta.test', sourceUrl: 'https://beta.test', attemptId: 'canary-2' }));
    const second = await run('quota-2', { businessTimeZone: 'America/Los_Angeles', clock: () => new Date('2026-12-09T20:00:00Z'), verifyApproval: () => true, verifyQualification: () => true, send: async () => { calls += 1; return { acknowledged: true }; } });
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

test('worker finalizes a rejected fresh-key reservation and replays its terminal result', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-worker-reconcile-'));
  const settings = {
    THREEDVR_REVENUE_LEDGER_FILE: path.join(tmp, 'ledger.sqlite'),
    THREEDVR_REVENUE_CANDIDATE_FILE: path.join(tmp, 'candidate.json'),
    THREEDVR_REVENUE_DELIVERY_ENABLED: 'true',
    THREEDVR_CRM_PROJECTION_ENABLED: '',
    THREEDVR_INBOX_STATE_FILE: path.join(tmp, 'missing-inbox.json'),
  };
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  candidate(settings.THREEDVR_REVENUE_CANDIDATE_FILE);
  let calls = 0;
  const send = async () => { calls++; throw new Error('ambiguous timeout'); };
  try {
    assert.equal((await run('first', { businessTimeZone: 'America/Los_Angeles', clock: () => new Date('2026-12-09T20:00:00Z'), verifyApproval: () => true, verifyQualification: () => true, send })).status, 'failed');
    const input = JSON.parse(fs.readFileSync(settings.THREEDVR_REVENUE_CANDIDATE_FILE, 'utf8'));
    fs.writeFileSync(settings.THREEDVR_REVENUE_CANDIDATE_FILE, JSON.stringify({ ...input, attemptId: 'fresh-key' }));
    const result = await run('second', { businessTimeZone: 'America/Los_Angeles', clock: () => new Date('2026-12-09T20:00:00Z'), verifyApproval: () => true, verifyQualification: () => true, send });
    const summary = JSON.parse(result.summary_json);
    assert.equal(result.status, 'failed');
    assert.equal(summary.sends, null);
    assert.match(summary.error, /reconciliation required/);
    const replay = await run('second', { businessTimeZone: 'America/Los_Angeles', clock: () => new Date('2026-12-09T20:00:00Z'), verifyApproval: () => true, verifyQualification: () => true, send });
    assert.equal(replay.replayed, true);
    assert.equal(replay.status, 'failed');
    assert.equal(calls, 1);
    const db = openLedger({ filePath: settings.THREEDVR_REVENUE_LEDGER_FILE });
    try {
      assert.equal(db.prepare("SELECT COUNT(*) AS total FROM revenue_runs WHERE status = 'running'").get().total, 0);
    } finally { db.close(); }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});


test('worker refuses default live delivery before reserving a candidate', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-worker-receipt-'));
  const settings = {
    THREEDVR_REVENUE_LEDGER_FILE: path.join(tmp, 'ledger.sqlite'),
    THREEDVR_REVENUE_CANDIDATE_FILE: path.join(tmp, 'candidate.json'),
    THREEDVR_REVENUE_DELIVERY_ENABLED: 'true',
    THREEDVR_CRM_PROJECTION_ENABLED: '',
    THREEDVR_INBOX_STATE_FILE: path.join(tmp, 'missing-inbox.json'),
  };
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  candidate(settings.THREEDVR_REVENUE_CANDIDATE_FILE);
  try {
    const result = await run('missing-adapter');
    assert.equal(result.status, 'failed');
    const summary = JSON.parse(result.summary_json);
    assert.equal(summary.sends, 0);
    assert.equal(summary.delivery.attempted, 0);
    assert.match(summary.delivery.error, /Provider-backed/);
    const db = openLedger({ filePath: settings.THREEDVR_REVENUE_LEDGER_FILE });
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS total FROM delivery_attempts').get().total, 0);
    } finally { db.close(); }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('worker refuses unapproved candidates before reservation or sender invocation', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-worker-approval-'));
  const settings = {
    THREEDVR_REVENUE_LEDGER_FILE: path.join(tmp, 'ledger.sqlite'),
    THREEDVR_REVENUE_CANDIDATE_FILE: path.join(tmp, 'candidate.json'),
    THREEDVR_REVENUE_DELIVERY_ENABLED: 'true',
    THREEDVR_CRM_PROJECTION_ENABLED: '',
    THREEDVR_INBOX_STATE_FILE: path.join(tmp, 'missing-inbox.json'),
  };
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  candidate(settings.THREEDVR_REVENUE_CANDIDATE_FILE);
  const data = JSON.parse(fs.readFileSync(settings.THREEDVR_REVENUE_CANDIDATE_FILE, 'utf8'));
  fs.writeFileSync(settings.THREEDVR_REVENUE_CANDIDATE_FILE, JSON.stringify({ ...data, approved: true }));
  let calls = 0;
  try {
    for (const [index, verifyApproval] of [undefined, () => false, () => ({}), async () => true, () => { throw new Error('approval offline'); }].entries()) {
      const result = await run('unapproved-' + index, { verifyApproval, send: async () => { calls++; return { acknowledged: true, messageId: 'never', transport: 'test' }; } });
      assert.equal(result.status, 'failed');
      assert.equal(JSON.parse(result.summary_json).sends, 0);
      assert.match(JSON.parse(result.summary_json).delivery.error, /approval required/);
    }
    assert.equal(calls, 0);
    const db = openLedger({ filePath: settings.THREEDVR_REVENUE_LEDGER_FILE });
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS total FROM delivery_attempts').get().total, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS total FROM prospects').get().total, 0);
    } finally { db.close(); }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('no-send worker reports a configured draft without claiming approval or contacting anyone', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-worker-draft-'));
  const settings = {
    THREEDVR_REVENUE_LEDGER_FILE: path.join(tmp, 'ledger.sqlite'),
    THREEDVR_REVENUE_CANDIDATE_FILE: path.join(tmp, 'candidate.json'),
    THREEDVR_REVENUE_DELIVERY_ENABLED: '',
    THREEDVR_CRM_PROJECTION_ENABLED: '',
    THREEDVR_INBOX_STATE_FILE: path.join(tmp, 'missing-inbox.json'),
  };
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  candidate(settings.THREEDVR_REVENUE_CANDIDATE_FILE);
  let calls = 0;
  const deps = { verifyApproval: () => { calls++; return true; }, send: async () => { calls++; } };
  try {
    const first = await run('draft-1', deps);
    const firstSummary = JSON.parse(first.summary_json);
    const draft = firstSummary.delivery.draft;
    assert.equal(first.status, 'succeeded');
    assert.equal(firstSummary.sends, 0);
    assert.equal(draft.status, 'awaiting_review');
    assert.match(draft.fingerprint, /^[a-f0-9]{64}$/);
    assert.equal(draft.qualificationVerified, false);
    assert.equal(draft.approvalVerified, false);
    assert.equal(first.summary_json.includes('owner@acme.test'), false);
    assert.equal(first.summary_json.includes('Commercial message'), false);
    const repeat = await run('draft-2', deps);
    assert.equal(JSON.parse(repeat.summary_json).delivery.draft.fingerprint, draft.fingerprint);
    const data = JSON.parse(fs.readFileSync(settings.THREEDVR_REVENUE_CANDIDATE_FILE, 'utf8'));
    fs.writeFileSync(settings.THREEDVR_REVENUE_CANDIDATE_FILE, JSON.stringify({ ...data, body: 'changed' }));
    const changed = await run('draft-3', deps);
    assert.notEqual(JSON.parse(changed.summary_json).delivery.draft.fingerprint, draft.fingerprint);
    fs.writeFileSync(settings.THREEDVR_REVENUE_CANDIDATE_FILE, '{');
    const invalid = await run('draft-4', deps);
    assert.equal(invalid.status, 'failed');
    assert.equal(JSON.parse(invalid.summary_json).sends, 0);
    assert.equal(calls, 0);
    const db = openLedger({ filePath: settings.THREEDVR_REVENUE_LEDGER_FILE });
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS total FROM prospects').get().total, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS total FROM delivery_attempts').get().total, 0);
    } finally { db.close(); }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('no-send worker rejects invalid prospect source, field types and missing configured file', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-worker-draft-validation-'));
  const settings = {
    THREEDVR_REVENUE_LEDGER_FILE: path.join(tmp, 'ledger.sqlite'),
    THREEDVR_REVENUE_CANDIDATE_FILE: path.join(tmp, 'candidate.json'),
    THREEDVR_REVENUE_DELIVERY_ENABLED: '',
    THREEDVR_CRM_PROJECTION_ENABLED: '',
    THREEDVR_INBOX_STATE_FILE: path.join(tmp, 'missing-inbox.json'),
  };
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  const file = settings.THREEDVR_REVENUE_CANDIDATE_FILE;
  candidate(file);
  const valid = JSON.parse(fs.readFileSync(file, 'utf8'));
  let calls = 0;
  const deps = { verifyApproval: () => { calls++; return true; }, send: async () => { calls++; } };
  try {
    const invalid = [
      null, [], { ...valid, name: {} }, { ...valid, contact: [] },
      { ...valid, subject: 42 }, { ...valid, body: true },
      { ...valid, attemptId: ' ' }, { ...valid, campaignId: {} },
      { ...valid, sourceUrl: 'not a URL' },
      { ...valid, sourceUrl: 'file:///tmp/test' },
      { ...valid, sourceUrl: 'https://user:pass@example.test' },
    ];
    for (const [i, input] of invalid.entries()) {
      fs.writeFileSync(file, JSON.stringify(input));
      const result = await run('invalid-draft-' + i, deps);
      const summary = JSON.parse(result.summary_json);
      assert.equal(result.status, 'failed');
      assert.equal(summary.sends, 0);
      assert.equal(summary.delivery.draft, undefined);
    }
    fs.unlinkSync(file);
    const missing = await run('missing-draft', deps);
    assert.equal(missing.status, 'failed');
    assert.equal(JSON.parse(missing.summary_json).sends, 0);
    assert.equal(calls, 0);
    const db = openLedger({ filePath: settings.THREEDVR_REVENUE_LEDGER_FILE });
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS total FROM prospects').get().total, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS total FROM delivery_attempts').get().total, 0);
    } finally { db.close(); }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('worker rejects malformed send quotas and respects explicit zero before reservation', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-worker-quota-validation-'));
  const settings = {
    THREEDVR_REVENUE_LEDGER_FILE: path.join(tmp, 'ledger.sqlite'),
    THREEDVR_REVENUE_CANDIDATE_FILE: path.join(tmp, 'candidate.json'),
    THREEDVR_REVENUE_DELIVERY_ENABLED: 'true',
    THREEDVR_CRM_PROJECTION_ENABLED: '',
    THREEDVR_INBOX_STATE_FILE: path.join(tmp, 'missing-inbox.json'),
    THREEDVR_REVENUE_DAILY_SEND_LIMIT: '1',
    THREEDVR_REVENUE_CAMPAIGN_SEND_LIMIT: '10',
  };
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  candidate(settings.THREEDVR_REVENUE_CANDIDATE_FILE);
  let calls = 0;
  const deps = { businessTimeZone: 'America/Los_Angeles', clock: () => new Date('2026-12-09T20:00:00Z'), verifyApproval: () => true, verifyQualification: () => true, send: async () => { calls++; return { acknowledged: true, messageId: 'never', transport: 'test' }; } };
  try {
    for (const key of ['THREEDVR_REVENUE_DAILY_SEND_LIMIT', 'THREEDVR_REVENUE_CAMPAIGN_SEND_LIMIT']) {
      for (const [index, value] of ['', ' ', 'NaN', 'Infinity', '1junk', '1.5', '-1', '9007199254740992'].entries()) {
        process.env[key] = value;
        const result = await run(key + '-' + index, deps);
        const summary = JSON.parse(result.summary_json);
        assert.equal(result.status, 'failed');
        assert.equal(summary.sends, 0);
        assert.equal(summary.delivery.attempted, 0);
        assert.match(summary.delivery.error, /Invalid revenue send quota/);
      }
      process.env[key] = '0';
      const zero = await run(key + '-zero', deps);
      assert.equal(zero.status, 'succeeded');
      assert.equal(JSON.parse(zero.summary_json).delivery.reason, 'quota exhausted');
      assert.equal(JSON.parse(zero.summary_json).sends, 0);
      process.env[key] = settings[key];
    }
    assert.equal(calls, 0);
    const db = openLedger({ filePath: settings.THREEDVR_REVENUE_LEDGER_FILE });
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS total FROM prospects').get().total, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS total FROM delivery_attempts').get().total, 0);
    } finally { db.close(); }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('an approved message is not independent prospect qualification', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-worker-qualification-'));
  const settings = {
    THREEDVR_REVENUE_LEDGER_FILE: path.join(tmp, 'ledger.sqlite'),
    THREEDVR_REVENUE_CANDIDATE_FILE: path.join(tmp, 'candidate.json'),
    THREEDVR_REVENUE_DELIVERY_ENABLED: 'true',
    THREEDVR_CRM_PROJECTION_ENABLED: '',
    THREEDVR_INBOX_STATE_FILE: path.join(tmp, 'missing-inbox.json'),
    THREEDVR_REVENUE_DAILY_SEND_LIMIT: '1',
    THREEDVR_REVENUE_CAMPAIGN_SEND_LIMIT: '10',
  };
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  candidate(settings.THREEDVR_REVENUE_CANDIDATE_FILE);
  const input = JSON.parse(fs.readFileSync(settings.THREEDVR_REVENUE_CANDIDATE_FILE, 'utf8'));
  fs.writeFileSync(settings.THREEDVR_REVENUE_CANDIDATE_FILE, JSON.stringify({ ...input, qualificationVerified: true }));
  let calls = 0;
  const send = async () => { calls++; throw new Error('unexpected send'); };
  try {
    for (const [i, verifyQualification] of [undefined, () => false, () => ({}), async () => true, () => { throw new Error('offline'); }].entries()) {
      const result = await run('qualification-' + i, { businessTimeZone: 'America/Los_Angeles', clock: () => new Date('2026-12-09T20:00:00Z'), verifyApproval: () => true, verifyQualification, send });
      const summary = JSON.parse(result.summary_json);
      assert.equal(result.status, 'failed');
      assert.equal(summary.sends, null);
      assert.match(summary.error, /Independent prospect qualification required/);
    }
    assert.equal(calls, 0);
    const db = openLedger({ filePath: settings.THREEDVR_REVENUE_LEDGER_FILE });
    try {
      for (const table of ['prospects', 'revenue_events', 'delivery_attempts']) {
        assert.equal(db.prepare('SELECT COUNT(*) AS total FROM ' + table).get().total, 0);
      }
    } finally { db.close(); }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('deduplicated contact cannot carry a different identity or campaign into delivery', async () => {
  const { prepareCandidate } = require('../thomas-agent/node/revenue-worker');
  const { createProspect } = require('../thomas-agent/node/revenue-ledger');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-worker-identity-'));
  const db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
  const original = { name: 'Synthetic', contact: 'owner@example.test',
    sourceUrl: 'https://example.test', campaignId: 'original-campaign',
    subject: 'Synthetic', body: 'Never send', attemptId: 'fixture' };
  try {
    const { prospect } = createProspect(db, original);
    for (const change of [
      { campaignId: 'other-campaign' }, { name: 'Other buyer' },
      { sourceUrl: 'https://other.example.test' }, { contact: 'mailto:owner@example.test' },
    ]) {
      assert.throws(() => prepareCandidate(db, { ...original, ...change },
        { verifyQualification: () => true }), /reconciliation required/);
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS total FROM prospects').get().total, 1);
    assert.equal(db.prepare('SELECT state FROM prospects WHERE id=?').get(prospect.id).state, 'prospect');
    assert.equal(db.prepare('SELECT COUNT(*) AS total FROM revenue_events').get().total, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS total FROM delivery_attempts').get().total, 0);
    const exact = prepareCandidate(db, original, { verifyQualification: () => true });
    assert.equal(exact.eligible, true);
    assert.equal(exact.prospect.id, prospect.id);
    assert.equal(exact.prospect.campaign_id, original.campaignId);
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('worker atomically reserves daily and campaign capacity across separate runs', async () => {
  for (const [daily, campaign, otherCampaign] of [['1', '10', 'other'], ['10', '1', 'market-research']]) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-worker-quota-race-'));
    const settings = {
      THREEDVR_REVENUE_LEDGER_FILE: path.join(tmp, 'ledger.sqlite'),
      THREEDVR_REVENUE_CANDIDATE_FILE: path.join(tmp, 'candidate.json'),
      THREEDVR_REVENUE_DELIVERY_ENABLED: 'true',
      THREEDVR_REVENUE_DAILY_SEND_LIMIT: daily,
      THREEDVR_REVENUE_CAMPAIGN_SEND_LIMIT: campaign,
      THREEDVR_CRM_PROJECTION_ENABLED: '',
      THREEDVR_INBOX_STATE_FILE: path.join(tmp, 'missing-inbox.json'),
    };
    const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
    Object.assign(process.env, settings);
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    let calls = 0;
    let first;
    try {
      candidate(settings.THREEDVR_REVENUE_CANDIDATE_FILE);
      const options = { businessTimeZone: 'America/Los_Angeles', clock: () => new Date('2026-12-09T20:00:00Z'), verifyApproval: () => true, verifyQualification: () => true, send: async () => {
        calls++;
        if (calls === 1) return pending;
        return { acknowledged: true, messageId: 'must-not-send', transport: 'test' };
      } };
      first = run('race-first', options);
      assert.equal(calls, 1);
      const data = JSON.parse(fs.readFileSync(settings.THREEDVR_REVENUE_CANDIDATE_FILE, 'utf8'));
      fs.writeFileSync(settings.THREEDVR_REVENUE_CANDIDATE_FILE, JSON.stringify({
        ...data, name: 'Beta', contact: 'owner@beta.test', sourceUrl: 'https://beta.test',
        attemptId: 'race-second', campaignId: otherCampaign,
      }));
      const second = await run('race-second', options);
      assert.equal(second.status, 'succeeded');
      assert.equal(JSON.parse(second.summary_json).delivery.reason, 'quota exhausted');
      assert.equal(JSON.parse(second.summary_json).sends, 0);
      assert.equal(calls, 1);
      const db = openLedger({ filePath: settings.THREEDVR_REVENUE_LEDGER_FILE });
      try {
        assert.equal(db.prepare('SELECT COUNT(*) AS total FROM delivery_attempts').get().total, 1);
        assert.equal(db.prepare('SELECT status FROM delivery_attempts').get().status, 'in_flight');
      } finally { db.close(); }
    } finally {
      release({ acknowledged: true, messageId: 'first', transport: 'test' });
      try { if (first) assert.equal(JSON.parse((await first).summary_json).sends, 1); }
      finally {
        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }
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
    THREEDVR_REVENUE_DAILY_SEND_LIMIT: '1',
    THREEDVR_REVENUE_CAMPAIGN_SEND_LIMIT: '10',
  };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  let sends = 0;
  const records = [];
  const options = {
    businessTimeZone: 'America/Los_Angeles', clock: () => new Date('2026-12-09T20:00:00Z'), verifyApproval: () => true,
    verifyQualification: () => true,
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
    const good = { fromEmail: 'opt-out@example.invalid', subject: 'Unsubscribe', optOut: true };
    fs.writeFileSync(inbox, JSON.stringify({ messages: {
      invalid: { fromEmail: 'not-sent@example.invalid', subject: 'Re: inquiry' },
      good,
    } }));
    const result = await run('projection-error', options);
    const summary = JSON.parse(result.summary_json);
    assert.equal(result.status, 'failed');
    assert.equal(summary.inbox.errors.length, 1);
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

test('worker requires trusted business hours before any candidate mutation or send', async () => {
  const { deliverCandidate } = require('../thomas-agent/node/revenue-worker');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-worker-hours-'));
  const settings = {
    THREEDVR_REVENUE_CANDIDATE_FILE: path.join(tmp, 'candidate.json'),
    THREEDVR_REVENUE_DELIVERY_ENABLED: 'true',
    THREEDVR_REVENUE_DAILY_SEND_LIMIT: '1',
    THREEDVR_REVENUE_CAMPAIGN_SEND_LIMIT: '10',
  };
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  candidate(settings.THREEDVR_REVENUE_CANDIDATE_FILE);
  const payload = JSON.parse(fs.readFileSync(settings.THREEDVR_REVENUE_CANDIDATE_FILE, 'utf8'));
  fs.writeFileSync(settings.THREEDVR_REVENUE_CANDIDATE_FILE, JSON.stringify({
    ...payload, businessTimeZone: 'UTC', localHour: 12, campaignAllowed: true
  }));
  try {
    const cases = [
      ['before', 'America/Los_Angeles', '2026-12-09T15:59:00Z', false],
      ['open', 'America/Los_Angeles', '2026-12-09T16:00:00Z', true],
      ['last minute', 'America/Los_Angeles', '2026-12-10T01:59:00Z', true],
      ['closed', 'America/Los_Angeles', '2026-12-10T02:00:00Z', false],
      ['missing zone', undefined, '2026-12-09T16:00:00Z', false],
      ['invalid zone', 'Invalid/Zone', '2026-12-09T16:00:00Z', false],
      ['invalid clock', 'America/Los_Angeles', 'invalid', false],
      ['summer DST', 'America/Los_Angeles', '2026-07-09T15:00:00Z', true],
      ['approval denied', 'America/Los_Angeles', '2026-12-09T16:00:00Z', false],
    ];
    for (const [i, [label, zone, instant, expected]] of cases.entries()) {
      const db = openLedger({ filePath: path.join(tmp, 'case-' + i + '.sqlite') });
      let calls = 0;
      try {
        const result = await deliverCandidate(db, {
          businessTimeZone: zone, clock: () => new Date(instant),
          verifyApproval: () => label !== 'approval denied', verifyQualification: () => true,
          send: async () => { calls++; return { acknowledged: true, messageId: 'synthetic', transport: 'test' }; },
        });
        assert.equal(calls, Number(expected), label);
        assert.equal(result.sends, Number(expected), label);
        for (const table of ['prospects', 'delivery_attempts']) {
          assert.equal(db.prepare('SELECT COUNT(*) AS total FROM ' + table).get().total, Number(expected), label);
        }
      } finally { db.close(); }
    }
    const db = openLedger({ filePath: path.join(tmp, 'boundary.sqlite') });
    let clockReads = 0, calls = 0;
    try {
      const result = await deliverCandidate(db, {
        businessTimeZone: 'America/Los_Angeles',
        clock: () => new Date(clockReads++ ? '2026-12-10T02:00:00Z' : '2026-12-10T01:59:59Z'),
        verifyApproval: () => true, verifyQualification: () => true,
        send: async () => { calls++; throw new Error('unexpected send'); },
      });
      assert.equal(calls, 0);
      assert.equal(result.sends, 0);
      assert.match(result.error, /window closed/);
    } finally { db.close(); }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});


test('Operator draft bridge requires complete ordered worker timestamps and an untruncated result', async () => {
  const { createHash } = require('node:crypto');
  const { recordOperatorDraft } = require('../thomas-agent/node/revenue-worker');
  const { createProspect, transitionProspect } = require('../thomas-agent/node/revenue-ledger');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-draft-receipt-'));
  const db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
  try {
    const draft = { name: 'Synthetic', contact: 'fixture@example.invalid', sourceUrl: 'https://example.invalid', campaignId: 'market-research', subject: 'Draft', body: 'Synthetic only', attemptId: 'draft-test' };
    const { prospect } = createProspect(db, draft);
    transitionProspect(db, { prospectId: prospect.id, toState: 'verified', idempotencyKey: 'fixture-verified' });
    const taskId = 'operator-http-fixture';
    const input = { prospectId: prospect.id, taskId, candidate: draft };
    const terminal = {
      id: taskId, status: 'completed', workerDeviceId: 'fixture-worker',
      createdAt: '2026-12-09T00:00:00Z', startedAt: '2026-12-09T00:00:01Z', updatedAt: '2026-12-09T00:00:02Z',
      resultText: JSON.stringify({ kind: 'operator_draft_prepared', prospectId: prospect.id,
        fingerprint: createHash('sha256').update(JSON.stringify(draft)).digest('hex'), approvalRequired: true }),
    };
    for (const override of [
      { createdAt: undefined }, { startedAt: undefined }, { updatedAt: undefined },
      { startedAt: 'invalid' }, { startedAt: '2026-12-08T00:00:00Z' },
      { updatedAt: '2026-12-09T00:00:00Z' }, { resultTruncated: true },
      { workerDeviceId: '' }, { status: 'running' }, { resultText: '{}' },
    ]) {
      await assert.rejects(recordOperatorDraft(db, input, { readTask: async () => ({ ...terminal, ...override }) }));
      assert.equal(db.prepare('SELECT state FROM prospects WHERE id = ?').get(prospect.id).state, 'verified');
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM revenue_events WHERE type = 'operator_draft_prepared'").get().n, 0);
    }
    const result = await recordOperatorDraft(db, input, { readTask: async () => terminal });
    assert.equal(result.prospect.state, 'drafted');
    assert.equal(JSON.parse(result.event.payload_json).approvalRequired, true);
    assert.equal((await recordOperatorDraft(db, input, { readTask: async () => terminal })).replayed, true);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM revenue_events WHERE type = 'operator_draft_prepared'").get().n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM delivery_attempts').get().n, 0);
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
