const test = require('node:test');
const assert = require('node:assert/strict');
const { makeProcessor, main } = require('../thomas-agent/node/inbox-monitor-loop');

function fakeTimers() {
  let id = 0;
  const jobs = new Map();
  return {
    schedule(fn) { jobs.set(++id, fn); return id; },
    cancel(key) { jobs.delete(key); },
    fire() { const entries = [...jobs.entries()]; jobs.clear(); for (const [, fn] of entries) fn(); },
  };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('reconnects reuse one processor and coalesce startup while a cycle runs', async () => {
  const timers = fakeTimers();
  const starts = [];
  const inbox = [];
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  const processInbox = makeProcessor({
    ...timers,
    runFreeSite: async reason => {
      starts.push(reason);
      if (starts.length === 1) await blocked;
      return { ok: true };
    },
    dispatch: async () => assert.fail('unexpected dispatch'),
    runInbox: async reason => inbox.push(reason),
  });
  const stop = new Error('stop simulated daemon');
  const processors = [];
  await assert.rejects(main({
    processInbox,
    watch: async processor => {
      processors.push(processor);
      processor('startup');
      timers.fire();
      await tick();
    },
    wait: async () => { if (processors.length === 3) throw stop; },
  }), error => error === stop);
  assert.equal(processors.length, 3);
  assert.ok(processors.every(p => p === processInbox));
  assert.deepEqual(starts, ['startup']);
  release();
  await tick();
  assert.deepEqual(starts, ['startup', 'startup']);
  assert.deepEqual(inbox, starts);
});

test('a stale debounce timer does not trigger an extra free-site or inbox cycle', async () => {
  const timers = fakeTimers();
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  const starts = [];
  const inbox = [];
  const processInbox = makeProcessor({
    ...timers,
    runFreeSite: async reason => {
      starts.push(reason);
      if (starts.length === 1) await blocked;
      return { ok: true };
    },
    dispatch: async () => assert.fail('unexpected dispatch'),
    runInbox: async reason => inbox.push(reason),
  });
  processInbox('startup');
  timers.fire();
  processInbox('new-message');
  release();
  await tick();
  timers.fire();
  await tick();
  assert.deepEqual(starts, ['startup', 'new-message']);
  assert.deepEqual(inbox, starts);
});

const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function startupFixture(mode) {
  const source = fs.readFileSync(path.join(__dirname, '../thomas-agent/node/inbox-monitor-loop.js'), 'utf8');
  const calls = [];
  const module = { exports: {} };
  const mockRequire = name => {
    if (name === 'path') return path;
    if (name === 'child_process') return {
      spawn(command, args) {
        calls.push({ command, args });
        const code = calls.length === 1 ? 1 : 0;
        return { on(event, handler) {
          if (event === 'exit') queueMicrotask(() => handler(code));
        } };
      },
    };
    if (name === 'imapflow' || name === './oauth-connection') return {};
    throw new Error('Unexpected fixture dependency: ' + name);
  };
  vm.runInNewContext(source + '\nmodule.exports.fixtureRunCommand = runCommand;', {
    module, require: mockRequire,
    process: { env: mode === undefined ? {} : { THREEDVR_INBOX_STARTUP_MODE: mode }, execPath: 'fixture-node' },
    __dirname: '/fixture/node',
    console: { log() {}, error() {} },
    setTimeout, clearTimeout,
  });
  return { ...module.exports, calls };
}

test('observe-only fences startup, new mail, reconnect and direct subprocess calls', async () => {
  const fixture = startupFixture('observe-only');
  const timers = fakeTimers();
  const processInbox = fixture.makeProcessor(timers);
  for (const reason of ['startup', 'new-message', 'startup']) {
    processInbox(reason);
    timers.fire();
    await tick();
  }
  const result = await fixture.fixtureRunCommand('must-not-spawn', [], 'fixture');
  assert.equal(result.skipped, true);
  assert.deepEqual(fixture.calls, []);
});

test('invalid explicit startup modes fail closed before processing', () => {
  for (const mode of ['', 'OBSERVE-ONLY', 'unknown']) {
    assert.throws(() => startupFixture(mode), /Invalid THREEDVR_INBOX_STARTUP_MODE/);
  }
});

test('unset and explicit live modes preserve existing command order in the isolated fixture', async () => {
  for (const mode of [undefined, 'live']) {
    const fixture = startupFixture(mode);
    const timers = fakeTimers();
    fixture.makeProcessor(timers)('startup');
    timers.fire();
    await tick();
    assert.deepEqual(fixture.calls.map(call => path.basename(call.command)),
      ['fixture-node', 'gh', 'ask-inbox']);
  }
});
