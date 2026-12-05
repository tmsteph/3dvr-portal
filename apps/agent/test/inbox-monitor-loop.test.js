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
