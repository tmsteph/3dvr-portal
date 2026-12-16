import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HostedTaskStore } from '../src/operator-runtime/hosted-task-store.js';
import { runHostedTaskOnce } from '../src/operator-runtime/hosted-task-worker.js';

test('submitted job executes and result survives reopening store', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'operator-worker-'));
  try {
    const path = join(dir, 'tasks.json');
    const store = new HostedTaskStore(path);
    await store.setBudget('pilot-a', 10);
    const request = { kind: 'repo-status', repository: 'tmsteph/3dvr-portal', idempotencyKey: 'worker-test-123' };
    const { task } = await store.submit('pilot-a', request, { reservationCents: 10 });
    const outcome = await runHostedTaskOnce(store, task.id, {
      fetchImpl: async () => ({ ok: true, json: async () => ({
        full_name: 'tmsteph/3dvr-portal', default_branch: 'main', open_issues_count: 5
      }) })
    });
    assert.equal(outcome.completed, true);
    assert.equal(JSON.parse((await new HostedTaskStore(path).get('pilot-a', task.id)).result).openIssues, 5);
    assert.equal(await store.get('pilot-b', task.id), null);
    assert.equal((await runHostedTaskOnce(store, task.id)).claimed, false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('expired claim never starts provider I/O, even before recovery', async () => {
  let calls = 0;
  const store = {
    claim: async () => ({ tenantId: 'pilot-a', status: 'running', leaseToken: 'old',
      leaseUntil: new Date(Date.now() - 1).toISOString(), kind: 'repo-status',
      repository: 'tmsteph/3dvr-portal' }),
    complete: async () => { throw new Error('must not complete'); }
  };
  const result = await runHostedTaskOnce(store, 'expired', {
    fetchImpl: async () => { calls++; throw new Error('must not fetch'); }
  });
  assert.equal(result.completed, false);
  assert.equal(calls, 0);
});

test('worker aborts transport at lease expiry without recovery and retains reservation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'operator-worker-expiry-'));
  try {
    const store = new HostedTaskStore(join(dir, 'tasks.json'));
    await store.setBudget('pilot-a', 10);
    const { task } = await store.submit('pilot-a', {
      kind: 'repo-status', repository: 'tmsteph/3dvr-portal', idempotencyKey: 'worker-expiry-123'
    }, { reservationCents: 10 });
    let aborted = false;
    const result = await runHostedTaskOnce(store, task.id, {
      leaseMs: 200, timeoutMs: 2000,
      fetchImpl: async (_url, { signal }) => new Promise((resolve, reject) => {
        const watchdog = setTimeout(() => reject(new Error('lease failed to abort')), 1000);
        const onAbort = () => { clearTimeout(watchdog); aborted = true; reject(signal.reason); };
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      })
    });
    assert.equal(aborted, true);
    assert.equal(result.completed, false);
    const current = await store.get('pilot-a', task.id);
    assert.equal(current.status, 'running');
    assert.ok(Date.parse(current.leaseUntil) <= Date.now());
    assert.equal((await store.budget('pilot-a')).reservedCents, 10);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('pre-aborted caller and ignored transport abort cannot publish results', async () => {
  let calls = 0;
  let completions = 0;
  const store = {
    claim: async () => ({ tenantId: 'pilot-a', status: 'running', leaseToken: 'current',
      leaseUntil: new Date(Date.now() + 10000).toISOString(), kind: 'repo-status',
      repository: 'tmsteph/3dvr-portal' }),
    complete: async () => { completions++; return true; }
  };
  const first = new AbortController();
  first.abort();
  assert.equal((await runHostedTaskOnce(store, 'one', { signal: first.signal,
    fetchImpl: async () => { calls++; throw new Error('must not fetch'); }
  })).completed, false);
  assert.equal(calls, 0);
  const second = new AbortController();
  assert.equal((await runHostedTaskOnce(store, 'two', { signal: second.signal,
    fetchImpl: async () => {
      calls++;
      second.abort();
      return { ok: true, json: async () => ({ full_name: 'tmsteph/3dvr-portal' }) };
    }
  })).completed, false);
  assert.equal(calls, 1);
  assert.equal(completions, 0);
});
