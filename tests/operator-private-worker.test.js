import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { runOnce } = createRequire(import.meta.url)('../scripts/ops/operator-private-worker.cjs');

test('private worker preserves legacy, running, unsafe, and policy-blocked tasks', async () => {
  const task = (id, patch = {}) => ({ id, status: 'queued', backend: 'codex', ...patch });
  const records = [task('legacy-shell', { backend: 'shell' }), task('legacy-auto'),
    task('operator-http-running', { status: 'running', claimExpiresAt: 0 }),
    task('operator-http-unsafe', { unsafe: true }), task('operator-http-policy-blocked'),
    task('operator-http-shell', { backend: 'shell' }), task('operator-http-completed', { status: 'completed' }),
    task('operator-http-ready'), task('operator-http-next')];
  const calls = [];
  const queue = {
    listTasks: options => { assert.deepEqual(options, { queueStore: 'sqlite', gunSync: false }); return records; },
    canWorkerRunTask: record => ({ ok: record.id !== 'operator-http-policy-blocked' }),
    runQueuedTask: (record, options) => { calls.push({ id: record.id, options }); return { ok: true }; }
  };
  assert.equal(await runOnce(queue), 1);
  assert.deepEqual(calls, [{ id: 'operator-http-ready', options: { queueStore: 'sqlite', gunSync: false } }]);
});

test('an idle queue does not dispatch or enqueue work', async () => {
  assert.equal(await runOnce({ listTasks: () => [], runQueuedTask: () => assert.fail('unexpected execution') }), 0);
});

test('worker does not count a lost claim or ambiguous executor result as execution', async () => {
  const queue = {
    listTasks: () => [{ id: 'operator-http-race', status: 'queued', backend: 'codex' }],
    canWorkerRunTask: () => ({ ok: true }),
  };
  for (const result of [
    { ok: false, skipped: true, reason: 'claimed by another worker' },
    { ok: false, skipped: true, reason: 'policy changed' },
    undefined,
    {},
  ]) {
    assert.equal(await runOnce({ ...queue, runQueuedTask: async () => result }), 0);
  }
  assert.equal(await runOnce({ ...queue, runQueuedTask: async () => ({ ok: false, error: 'terminal failure' }) }), 1);
});

test('private worker serves oldest eligible signed task despite new arrivals', async () => {
  const task = (id, createdAt, patch = {}) => ({
    id: `operator-http-${id}`, createdAt, updatedAt: createdAt,
    status: 'queued', backend: 'codex', ...patch
  });
  const old = task('old', '2026-12-08T01:00:00Z');
  const blocked = task('blocked', '2026-12-08T00:00:00Z');
  const running = task('running', '2026-12-08T00:00:00Z', { status: 'running' });
  const unsafe = task('unsafe', '2026-12-08T00:00:00Z', { unsafe: true });
  const newer = task('new', '2026-12-08T02:00:00Z');
  const latest = task('latest', '2026-12-08T03:00:00Z');
  const calls = [];
  const queue = {
    listTasks: () => [latest, newer, running, old, unsafe, blocked].filter(record => !calls.includes(record.id)),
    canWorkerRunTask: record => ({ ok: record !== blocked }),
    runQueuedTask: record => { calls.push(record.id); return { ok: true }; }
  };
  assert.equal(await runOnce(queue), 1);
  assert.equal(await runOnce(queue), 1);
  assert.equal(await runOnce(queue), 1);
  assert.equal(await runOnce(queue), 0);
  assert.deepEqual(calls, [old.id, newer.id, latest.id]);
});
