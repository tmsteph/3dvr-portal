const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { normalizeTaskRecord, readTask, runQueuedTask } = require('../thomas-agent/node/agent-task-queue');
const store = require('../thomas-agent/node/task-queue-sqlite-store');

// Proposal-only adapter: fictional authenticated identities supplied by the
// fixture. The existing SQLite queue handles actual persistence and claims.
// This is NOT a production authentication, transport or delegation endpoint.
const START = Date.parse('2027-01-01T00:00:00Z');
const peers = ['agent-a', 'agent-b', 'agent-c'];

class MemoryNode {
  constructor(rows = new Map(), keys = []) { this.rows = rows; this.keys = keys; }
  get(key) { return new MemoryNode(this.rows, [...this.keys, key]); }
  put(record, callback) {
    this.rows.set(this.keys.join('/'), record);
    callback?.({ ok: true });
  }
  once(callback) { callback(this.rows.get(this.keys.join('/')) || null); }
}

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mesh-contract-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const grants = new Map(peers.map(id => [id, {
    workspace: 'fictional-workspace', expires: START + 10000,
    actions: ['fixture.echo'], revoked: false,
  }]));
  let calls = 0;
  const acknowledgments = new Map();
  const base = {
    queueStore: 'sqlite', queueDb: path.join(dir, 'queue.sqlite'),
    gunSync: false, rootNode: new MemoryNode(), force: true,
    workerRiskClasses: 'read_only', workerCapabilities: 'node',
  };

  function authorize(actor, workspace, now) {
    const grant = grants.get(actor);
    assert.ok(grant && !grant.revoked && now < grant.expires, 'inactive identity');
    assert.equal(grant.workspace, workspace, 'wrong workspace');
    assert.ok(grant.actions.includes('fixture.echo'), 'action not allowed');
  }
  function route(envelope) {
    assert.notEqual(envelope.sender, envelope.recipient);
    const id = 'mesh-fixture-' + createHash('sha256')
      .update(JSON.stringify([envelope.workspace, envelope.sender, envelope.recipient, envelope.key]))
      .digest('hex').slice(0, 24);
    return { id, options: { ...base, ownerAlias: envelope.workspace + ':' + envelope.recipient } };
  }
  function validate(envelope, now) {
    assert.equal(envelope.action, 'fixture.echo', 'action not allowed');
    assert.ok(now <= envelope.deadline, 'deadline passed');
    authorize(envelope.sender, envelope.workspace, now);
    authorize(envelope.recipient, envelope.workspace, now);
  }
  async function submit(actor, envelope, now = START) {
    assert.equal(actor, envelope.sender, 'sender mismatch');
    validate(envelope, now);
    const { id, options } = route(envelope);
    const task = JSON.stringify(envelope);
    const existing = await readTask(id, options);
    if (existing) {
      assert.equal(existing.task, task, 'idempotency conflict');
      return existing;
    }
    // This local fixture serializes admissions. Existing import preserves a
    // newer record; a production adapter needs its own atomic insert policy.
    store.importTask(normalizeTaskRecord({
      id, task, backend: 'auto', requiredCapabilities: 'node',
      riskClass: 'read_only', requestedBy: actor, status: 'queued',
      createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(),
    }), options);
    return readTask(id, options);
  }
  async function receive(actor, envelope, now = START) {
    assert.equal(actor, envelope.recipient, 'recipient mismatch');
    validate(envelope, now);
    const { id, options } = route(envelope);
    const row = await readTask(id, options);
    assert.ok(row, 'missing task');
    assert.equal(row.task, JSON.stringify(envelope), 'envelope mismatch');
    return row;
  }
  async function execute(actor, envelope, now = START) {
    const row = await receive(actor, envelope, now);
    const { id, options } = route(envelope);
    if (row.status !== 'queued') return row;
    await runQueuedTask(row, {
      ...options, deviceId: actor,
      recordLifeEventImpl: async () => {},
      runAgentTaskImpl: async args => {
        const actual = JSON.parse(args.at(-1));
        assert.deepEqual(actual, envelope);
        const running = await readTask(id, options);
        assert.equal(running.status, 'running');
        assert.equal(running.workerDeviceId, actor);
        acknowledgments.set(id, { id, actor, status: running.status });
        calls += 1;
        return { ok: true, backend: 'fixture', result: { stdout: 'echo:' + actual.payload } };
      },
    });
    return readTask(id, options);
  }
  async function receipt(actor, envelope, now = START) {
    assert.equal(actor, envelope.sender, 'sender mismatch');
    authorize(actor, envelope.workspace, now);
    const { id, options } = route(envelope);
    const row = await readTask(id, options);
    assert.equal(row.task, JSON.stringify(envelope), 'envelope mismatch');
    return row;
  }
  const envelope = (sender = peers[0], recipient = peers[1], overrides = {}) => ({
    workspace: 'fictional-workspace', sender, recipient, key: sender + ':' + recipient,
    action: 'fixture.echo', payload: 'synthetic-only', deadline: START + 5000, ...overrides,
  });
  return { grants, envelope, submit, receive, execute, receipt, acknowledgments, route,
    calls: () => calls };
}

for (const sender of peers) for (const recipient of peers) {
  if (sender === recipient) continue;
  test('directed handoff ' + sender + ' -> ' + recipient, async t => {
    const f = await fixture(t);
    const e = f.envelope(sender, recipient);
    const submitted = await f.submit(sender, e);
    assert.equal(submitted.status, 'queued');
    assert.equal((await f.receive(recipient, e)).id, submitted.id);
    const terminal = await f.execute(recipient, e);
    assert.equal(terminal.status, 'completed');
    assert.deepEqual(f.acknowledgments.get(submitted.id), {
      id: submitted.id, actor: recipient, status: 'running',
    });
    const receipt = await f.receipt(sender, e);
    assert.equal(receipt.workerDeviceId, recipient);
    assert.equal(receipt.resultSummary, 'echo:synthetic-only');
    assert.equal((await f.submit(sender, e)).status, 'completed');
    assert.equal((await f.execute(recipient, e)).status, 'completed');
    assert.equal(f.calls(), 1);
  });
}

test('wrong workspace, forged sender and unauthorized action fail before queue admission', async t => {
  const f = await fixture(t);
  const e = f.envelope();
  await assert.rejects(f.submit(e.sender, { ...e, workspace: 'other' }), /wrong workspace/);
  await assert.rejects(f.submit('agent-c', e), /sender mismatch/);
  await assert.rejects(f.submit(e.sender, { ...e, action: 'external.write' }), /action not allowed/);
  const { id, options } = f.route(e);
  assert.equal(await readTask(id, options), null);
  assert.equal(f.calls(), 0);
});

test('expired or revoked recipient cannot execute queued work', async t => {
  const f = await fixture(t);
  const e = f.envelope();
  await f.submit(e.sender, e);
  f.grants.get(e.recipient).expires = START + 1;
  await assert.rejects(f.execute(e.recipient, e, START + 2), /inactive identity/);
  f.grants.get(e.recipient).expires = START + 10000;
  f.grants.get(e.recipient).revoked = true;
  await assert.rejects(f.execute(e.recipient, e), /inactive identity/);
  assert.equal((await f.receipt(e.sender, e)).status, 'queued');
  assert.equal(f.calls(), 0);
});

test('deadline and wrong recipient fail closed; retry payload conflict is rejected', async t => {
  const f = await fixture(t);
  const e = f.envelope();
  await f.submit(e.sender, e);
  await assert.rejects(f.execute(e.recipient, e, START + 5001), /deadline passed/);
  await assert.rejects(f.receive('agent-c', e), /recipient mismatch/);
  await assert.rejects(f.receipt('agent-c', e), /sender mismatch/);
  await assert.rejects(f.submit(e.sender, { ...e, payload: 'different' }), /idempotency conflict/);
  assert.equal((await f.receipt(e.sender, e)).status, 'queued');
  assert.equal(f.calls(), 0);
});

test('all six routes share one queue database and concurrent claims do not duplicate effects', async t => {
  const f = await fixture(t);
  const routes = peers.flatMap(sender => peers.filter(recipient => recipient !== sender)
    .map(recipient => f.envelope(sender, recipient)));
  for (const e of routes) await f.submit(e.sender, e);
  await Promise.all(routes.flatMap(e => [
    f.execute(e.recipient, e), f.execute(e.recipient, e),
  ]));
  for (const e of routes) {
    const row = await f.receipt(e.sender, e);
    assert.equal(row.status, 'completed');
    assert.equal(row.workerDeviceId, e.recipient);
    assert.equal(row.resultSummary, 'echo:synthetic-only');
    assert.equal(f.acknowledgments.get(row.id).actor, e.recipient);
  }
  assert.equal(f.calls(), 6);
});
