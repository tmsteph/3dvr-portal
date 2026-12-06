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

function startupFixture(mode, { env = {}, oauthEmail = '3dvr.tech@gmail.com', failure = '' } = {}) {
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
    if (name === 'imapflow') return { ImapFlow: class {
      on() {}
      async connect() {
        calls.push({ command: 'fixture-connect' });
        if (failure === 'connect') throw new Error('fixture connect failed');
      }
      async getMailboxLock(...args) {
        calls.push({ command: 'fixture-lock', args });
        if (failure === 'lock') throw new Error('fixture lock failed');
        return { release() { calls.push({ command: 'fixture-release' }); } };
      }
      get usable() { return failure === 'logout'; }
      async logout() {
        calls.push({ command: 'fixture-logout' });
        throw new Error('fixture logout failed');
      }
      close() { calls.push({ command: 'fixture-close' }); }
    } };
    if (name === './oauth-connection') return { async getOAuthAccessToken() {
      calls.push({ command: 'fixture-oauth' });
      return { email: oauthEmail, accessToken: 'fixture-only' };
    } };
    throw new Error('Unexpected fixture dependency: ' + name);
  };
  vm.runInNewContext(source + '\nmodule.exports.fixtureRunCommand = runCommand; module.exports.fixtureResolveImapAuth = resolveImapAuth; module.exports.fixtureWatch = watchConnection;', {
    module, require: mockRequire,
    process: { env: { ...env, ...(mode === undefined ? {} : { THREEDVR_INBOX_STARTUP_MODE: mode }) }, execPath: 'fixture-node' },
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

test('observe-only refuses unasserted owners and nonstandard endpoints before OAuth', async () => {
  const owner = '3dvr.tech@gmail.com';
  for (const env of [
    {},
    { THREEDVR_INBOX_OBSERVE_OWNER: 'other@example.invalid' },
    { THREEDVR_INBOX_OBSERVE_OWNER: owner, GMAIL_USER: 'other@example.invalid' },
    { THREEDVR_INBOX_OBSERVE_OWNER: owner, THREEDVR_INBOX_IMAP_HOST: 'other.example.invalid' },
    { THREEDVR_INBOX_OBSERVE_OWNER: owner, THREEDVR_INBOX_IMAP_PORT: '143' },
    { THREEDVR_INBOX_OBSERVE_OWNER: owner, THREEDVR_INBOX_IMAP_TLS: 'false' },
  ]) {
    const fixture = startupFixture('observe-only', { env });
    await assert.rejects(fixture.fixtureResolveImapAuth(), /Observe-only requires/);
    assert.deepEqual(fixture.calls, []);
  }
});

test('observe-only requires the actual OAuth identity rather than a fallback', async () => {
  const owner = '3dvr.tech@gmail.com';
  const env = { THREEDVR_INBOX_OBSERVE_OWNER: owner };
  for (const oauthEmail of ['', 'other@example.invalid']) {
    const fixture = startupFixture('observe-only', { env, oauthEmail });
    await assert.rejects(fixture.fixtureResolveImapAuth(), /OAuth identity does not match/);
    assert.deepEqual(fixture.calls.map(call => call.command), ['fixture-oauth']);
  }
  const matching = startupFixture('observe-only', { env, oauthEmail: owner });
  assert.equal((await matching.fixtureResolveImapAuth()).user, owner);
  const password = startupFixture('observe-only', { env: { ...env, GMAIL_APP_PASSWORD: 'fixture-only' } });
  assert.equal((await password.fixtureResolveImapAuth()).user, owner);
  assert.deepEqual(password.calls, []);
  const live = startupFixture('live', { oauthEmail: 'other@example.invalid' });
  assert.equal((await live.fixtureResolveImapAuth()).user, 'other@example.invalid');
});


test('observe-only opens INBOX read-only and rejects other folders before OAuth', async () => {
  const env = { THREEDVR_INBOX_OBSERVE_OWNER: '3dvr.tech@gmail.com' };
  const recovery = startupFixture('observe-only', { env });
  await recovery.fixtureWatch(() => {});
  const lock = recovery.calls.find(call => call.command === 'fixture-lock');
  assert.equal(lock.args[0], 'INBOX');
  assert.equal(lock.args[1].readOnly, true);
  assert.deepEqual(recovery.calls.slice(-2).map(call => call.command), ['fixture-release', 'fixture-close']);
  const other = startupFixture('observe-only', { env: { ...env, THREEDVR_INBOX_MAILBOX: 'Other' } });
  await assert.rejects(other.fixtureWatch(() => {}), /Observe-only requires the INBOX mailbox/);
  assert.deepEqual(other.calls, []);
  const live = startupFixture('live', { env: { THREEDVR_INBOX_MAILBOX: 'Other' } });
  await live.fixtureWatch(() => {});
  assert.deepEqual(live.calls.find(call => call.command === 'fixture-lock').args, ['Other']);
});


test('connection and mailbox-lock failures close the client before reconnect', async () => {
  const env = { THREEDVR_INBOX_OBSERVE_OWNER: '3dvr.tech@gmail.com' };
  for (const failure of ['connect', 'lock']) {
    const fixture = startupFixture('observe-only', { env, failure });
    await assert.rejects(fixture.fixtureWatch(() => assert.fail('unexpected startup')), new RegExp('fixture ' + failure + ' failed'));
    assert.deepEqual(fixture.calls.map(call => call.command), failure === 'connect'
      ? ['fixture-oauth', 'fixture-connect', 'fixture-close']
      : ['fixture-oauth', 'fixture-connect', 'fixture-lock', 'fixture-close']);
  }
});

test('logout failure still closes the connection without hiding the original error', async () => {
  const fixture = startupFixture('observe-only', {
    env: { THREEDVR_INBOX_OBSERVE_OWNER: '3dvr.tech@gmail.com' }, failure: 'logout',
  });
  await assert.rejects(fixture.fixtureWatch(() => { throw new Error('fixture callback failed'); }), /fixture callback failed/);
  assert.deepEqual(fixture.calls.slice(-3).map(call => call.command), ['fixture-release', 'fixture-logout', 'fixture-close']);
});
