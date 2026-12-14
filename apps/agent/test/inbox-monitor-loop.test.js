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
  let finishConnection = () => {};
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
      constructor() {
        this.closed = false;
        finishConnection = () => {
          this.closed = true;
          this.closeHandler?.();
        };
      }
      on(event, handler) { if (event === 'close') this.closeHandler = handler; }
      async connect() {
        calls.push({ command: 'fixture-connect' });
        if (failure === 'connect') throw new Error('fixture connect failed');
      }
      async getMailboxLock(...args) {
        calls.push({ command: 'fixture-lock', args });
        if (failure === 'lock') throw new Error('fixture lock failed');
        if (failure === 'closed') finishConnection();
        return { release() { calls.push({ command: 'fixture-release' }); } };
      }
      get usable() { return failure !== 'unusable' && !this.closed; }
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
  return { ...module.exports, calls, fixtureWatch: (callback, onReady) => module.exports.fixtureWatch(reason => {
    callback(reason);
    finishConnection();
  }, onReady) };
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

test('both startup modes reject closed or unusable mailbox locks before startup', async () => {
  const env = { THREEDVR_INBOX_OBSERVE_OWNER: '3dvr.tech@gmail.com' };
  for (const mode of ['live', 'observe-only']) {
    for (const failure of ['closed', 'unusable']) {
      const fixture = startupFixture(mode, { env, failure });
      await assert.rejects(fixture.fixtureWatch(() => assert.fail('unexpected startup')), /Inbox connection not ready/);
      assert.deepEqual(fixture.calls.map(call => call.command), ['fixture-oauth', 'fixture-connect', 'fixture-lock', 'fixture-release', 'fixture-close']);
    }
    const healthy = startupFixture(mode, { env });
    const reasons = [];
    await healthy.fixtureWatch(reason => reasons.push(reason));
    assert.deepEqual(reasons, ['startup']);
  }
});

test('logout failure still closes the connection without hiding the original error', async () => {
  const fixture = startupFixture('observe-only', {
    env: { THREEDVR_INBOX_OBSERVE_OWNER: '3dvr.tech@gmail.com' }, failure: 'logout',
  });
  await assert.rejects(fixture.fixtureWatch(() => { throw new Error('fixture callback failed'); }), /fixture callback failed/);
  assert.deepEqual(fixture.calls.slice(-3).map(call => call.command), ['fixture-release', 'fixture-logout', 'fixture-close']);
});


test('manual inbox runner rejects recovery and invalid modes before and after config', () => {
  const os = require('node:os');
  const { spawnSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-manual-guard-'));
  try {
    const scripts = path.join(dir, 'scripts');
    fs.mkdirSync(scripts);
    fs.mkdirSync(path.join(scripts, 'lib'));
    for (const file of ['ask-inbox-daemon', 'lib/platform.sh']) {
      fs.copyFileSync(path.join(__dirname, '../thomas-agent/scripts', file), path.join(scripts, file));
    }
    fs.writeFileSync(path.join(scripts, 'ask-inbox'), '#!/bin/sh\nprintf "FIXTURE_RUNNER_INVOKED\\n"\n', { mode: 0o700 });
    const config = path.join(dir, 'env');
    const invoke = (caller, configured) => {
      if (configured === undefined) {
        fs.rmSync(config, { force: true });
      } else {
        fs.writeFileSync(config, 'THREEDVR_INBOX_STARTUP_MODE=' + configured + '\n');
      }
      const env = { PATH: process.env.PATH, HOME: dir, THREEDVR_CONFIG_FILE: config };
      if (caller !== undefined) env.THREEDVR_INBOX_STARTUP_MODE = caller;
      return spawnSync('bash', [path.join(scripts, 'ask-inbox-daemon'), 'run-now'], { env, encoding: 'utf8', timeout: 5000 });
    };
    for (const [caller, configured] of [
      ['observe-only', 'live'], ['invalid', 'live'], ['', 'live'],
      [undefined, 'observe-only'], ['live', 'observe-only'], [undefined, 'invalid'],
    ]) {
      const result = invoke(caller, configured);
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /manual processing refused/);
      assert.doesNotMatch(result.stdout, /FIXTURE_RUNNER_INVOKED/);
    }
    for (const [caller, configured] of [[undefined, undefined], [undefined, 'live'], ['live', undefined]]) {
      const result = invoke(caller, configured);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /FIXTURE_RUNNER_INVOKED/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('startup launch preserves observe-only intent across parent and tmux child config loads', () => {
  const os = require('node:os');
  const { spawnSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-startup-guard-'));
  const owner = '3dvr.tech@gmail.com';
  try {
    const scripts = path.join(dir, 'scripts');
    const bin = path.join(dir, 'bin');
    const fallback = path.join(dir, 'fallback');
    for (const folder of [path.join(scripts, 'lib'), bin, fallback]) {
      fs.mkdirSync(folder, { recursive: true });
    }
    for (const file of ['ask-inbox-daemon', 'lib/platform.sh']) {
      fs.copyFileSync(path.join(__dirname, '../thomas-agent/scripts', file), path.join(scripts, file));
    }
    const stub = (folder, name, source) => fs.writeFileSync(path.join(folder, name), source, { mode: 0o700 });
    stub(bin, 'node', '#!/bin/bash\nset -eu\n[[ "$2" == --startup-ready-file ]]\nprintf "NODE_MODE=%s OWNER=%s\\n" "$THREEDVR_INBOX_STARTUP_MODE" "$THREEDVR_INBOX_OBSERVE_OWNER"\nprintf "%s\\n" "$$" > "$3.tmp"\n/bin/mv "$3.tmp" "$3"\n/bin/sleep 2\n');
    stub(bin, 'tmux', [
      '#!/bin/bash',
      'set -eu',
      'case "$1" in',
      '  has-session) exit 1;;',
      '  new-session)',
      '    if [[ "$TEST_CHILD_CONFIG" == live ]]; then',
      '      printf "THREEDVR_INBOX_STARTUP_MODE=live\\n" > "$THREEDVR_CONFIG_FILE"',
      '    elif [[ "$TEST_CHILD_CONFIG" == owner ]]; then',
      '      printf "THREEDVR_INBOX_STARTUP_MODE=observe-only\\nTHREEDVR_INBOX_OBSERVE_OWNER=wrong@example.invalid\\n" > "$THREEDVR_CONFIG_FILE"',
      '    fi',
      '    shift 7',
      '    if [[ "$TEST_CHILD_CONFIG" != none ]]; then',
      '      # Exercise the actual child guard and propagate its exit.',
      '      "$@" </dev/null >/dev/null 2>&1 &',
      '      pid=$!',
      '      # If the guard is broken, allow the ready child to be observed.',
      '      /bin/sleep 0.2',
      '      if kill -0 "$pid" 2>/dev/null; then printf "%s\\n" "$pid"; exit 0; fi',
      '      wait "$pid"; exit $?;',
      '    fi',
      '    "$@" </dev/null >/dev/null 2>&1 &',
      '    printf "%s\\n" "$!";;',

      '  *) exit 90;;',
      'esac',
      '',
    ].join('\n'));
    stub(fallback, 'setsid', '#!/bin/bash\nexec "$@"\n');
    for (const util of ['bash', 'dirname', 'mkdir', 'flock', 'mktemp', 'rm', 'sleep', 'cat']) {
      const found = spawnSync('bash', ['-c', 'command -v "$1"', 'bash', util], { encoding: 'utf8' });
      assert.equal(found.status, 0, found.stderr);
      fs.symlinkSync(found.stdout.trim(), path.join(fallback, util));
    }
    fs.symlinkSync(path.join(bin, 'node'), path.join(fallback, 'node'));
    const configFile = path.join(dir, 'env');
    const pause = new Int32Array(new SharedArrayBuffer(4));
    const runCase = (lane, caller, assertedOwner, configMode, configOwner, childConfig, expected) => {
      const state = fs.mkdtempSync(path.join(dir, 'state-'));
      const log = path.join(state, 'inbox-daemon.log');
      const config = [];
      if (configMode !== undefined) config.push('THREEDVR_INBOX_STARTUP_MODE=' + configMode);
      if (configOwner !== undefined) config.push('THREEDVR_INBOX_OBSERVE_OWNER=' + configOwner);
      fs.writeFileSync(configFile, config.join('\n') + '\n');
      fs.writeFileSync(log, '');
      fs.rmSync(path.join(state, 'inbox-daemon.pid'), { force: true });
      const env = {
        PATH: lane === 'fallback' ? fallback : bin + ':/usr/bin:/bin',
        HOME: dir,
        THREEDVR_CONFIG_FILE: configFile,
        THREEDVR_AUTOPILOT_STATE_DIR: state,
        TEST_CHILD_CONFIG: childConfig,
      };
      if (caller !== undefined) env.THREEDVR_INBOX_STARTUP_MODE = caller;
      if (assertedOwner !== undefined) env.THREEDVR_INBOX_OBSERVE_OWNER = assertedOwner;
      const result = spawnSync('/bin/bash', [path.join(scripts, 'ask-inbox-daemon'), 'start'], { env, encoding: 'utf8', timeout: 5000 });
      const context = JSON.stringify({ lane, caller, assertedOwner, configMode, configOwner, childConfig, expected });
      assert.ifError(result.error);
      if (expected === 'deny') {
        assert.equal(result.status, 1, context + ': ' + result.stderr);
        assert.doesNotMatch(fs.readFileSync(log, 'utf8'), /NODE_MODE=/, context);
      } else {
        assert.equal(result.status, 0, context + ': ' + result.stderr);
        // The setsid fallback starts asynchronously; wait only for the synthetic marker.
        for (let attempt = 0; attempt < 20 && !fs.readFileSync(log, 'utf8').includes('NODE_MODE='); attempt++) {
          Atomics.wait(pause, 0, 0, 25);
        }
        const expectedOwner = expected === 'observe-only' ? owner : '';
        assert.equal(fs.readFileSync(log, 'utf8').trim(), 'NODE_MODE=' + expected + ' OWNER=' + expectedOwner, context);
        assert.match(result.stdout, /Inbox startup acknowledged/, context);
        assert.equal(fs.existsSync(path.join(state, 'start.pending')), false, context);
      }
    };
    for (const lane of ['tmux', 'fallback']) {
      runCase(lane, 'observe-only', owner, 'live', owner, 'none', 'deny');
      runCase(lane, 'observe-only', owner, 'observe-only', owner, 'none', 'observe-only');
      runCase(lane, 'observe-only', owner, undefined, undefined, 'none', 'observe-only');
      runCase(lane, 'observe-only', undefined, 'observe-only', owner, 'none', 'deny');
      runCase(lane, 'observe-only', owner, 'observe-only', 'wrong@example.invalid', 'none', 'deny');
      runCase(lane, 'invalid', owner, 'live', owner, 'none', 'deny');
      runCase(lane, undefined, undefined, undefined, undefined, 'none', 'live');
      runCase(lane, undefined, undefined, 'observe-only', owner, 'none', 'observe-only');
    }
    runCase('tmux', 'observe-only', owner, 'observe-only', owner, 'live', 'deny');
    runCase('tmux', 'observe-only', owner, 'observe-only', owner, 'owner', 'deny');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mailbox events are fenced before readiness and after close in both startup modes', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../thomas-agent/node/inbox-monitor-loop.js'), 'utf8');
  for (const mode of ['live', 'observe-only']) {
    for (const failure of [true, false]) {
      const events = [];
      const handlers = {};
      let usable = true;
      class Fake {
        on(event, callback) { handlers[event] = callback; }
        get usable() { return usable; }
        async connect() { handlers.exists({ count: 1, prevCount: 0 }); }
        async getMailboxLock() {
          handlers.exists({ count: 2, prevCount: 1 });
          if (failure) throw new Error('lock failed');
          return { release() { handlers.exists({ count: 5, prevCount: 4 }); } };
        }
        async logout() {}
        close() { usable = false; handlers.close(); }
      }
      const module = { exports: {} };
      const mockRequire = name => {
        if (name === 'path') return path;
        if (name === 'imapflow') return { ImapFlow: Fake };
        if (name === 'child_process') return { spawn() { assert.fail('unexpected spawn'); } };
        if (name === './oauth-connection') return {
          getOAuthAccessToken: async () => ({ email: '3dvr.tech@gmail.com', accessToken: 'fixture' }),
        };
        throw new Error('Unexpected fixture dependency: ' + name);
      };
      vm.runInNewContext(source + '\nmodule.exports.watch = watchConnection;', {
        module, require: mockRequire,
        process: { env: { THREEDVR_INBOX_STARTUP_MODE: mode, THREEDVR_INBOX_OBSERVE_OWNER: '3dvr.tech@gmail.com' }, execPath: 'fixture' },
        __dirname: '/fixture',
        console: { log() {}, error() {} },
        setTimeout, clearTimeout,
      });
      const result = module.exports.watch(reason => {
        events.push(reason);
        if (reason === 'startup') {
          handlers.exists({ count: 3, prevCount: 2 });
          handlers.close();
          handlers.exists({ count: 4, prevCount: 3 });
        }
      });
      if (failure) await assert.rejects(result, /lock failed/);
      else await result;
      assert.deepEqual(events, failure ? [] : ['startup', 'new-message'], mode + ' failure=' + failure);
    }
  }
});

test('startup acknowledgment is atomic, exclusive and emitted once', () => {
  const { makeStartupAcknowledgment } = require('../thomas-agent/node/inbox-monitor-loop');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'inbox-ack-'));
  try {
    const target = path.join(dir, 'ready');
    const acknowledge = makeStartupAcknowledgment(target);
    assert.equal(fs.existsSync(target), false);
    acknowledge();
    assert.equal(fs.readFileSync(target, 'utf8'), String(process.pid) + '\n');
    assert.equal(fs.statSync(target).mode & 0o777, 0o600);
    acknowledge();
    assert.throws(makeStartupAcknowledgment(target), /EEXIST/);
    assert.deepEqual(fs.readdirSync(dir), ['ready']);
    assert.throws(() => makeStartupAcknowledgment('relative'), /absolute/);
    makeStartupAcknowledgment()();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('startup acknowledgment happens after usable mailbox lock and before processing', async () => {
  const env = { THREEDVR_INBOX_OBSERVE_OWNER: '3dvr.tech@gmail.com' };
  for (const mode of ['live', 'observe-only']) {
    for (const failure of ['connect', 'lock', 'closed', 'unusable', '']) {
      const fixture = startupFixture(mode, { env, failure });
      const sequence = [];
      const result = fixture.fixtureWatch(() => sequence.push('process'), () => {
        assert.equal(fixture.calls.at(-1).command, 'fixture-lock');
        sequence.push('ack');
      });
      if (failure) await assert.rejects(result);
      else await result;
      assert.deepEqual(sequence, failure ? [] : ['ack', 'process']);
    }
    const fixture = startupFixture(mode, { env });
    await assert.rejects(fixture.fixtureWatch(() => assert.fail('processing after ack failure'), () => {
      throw new Error('fixture ack failed');
    }), /fixture ack failed/);
  }
});
