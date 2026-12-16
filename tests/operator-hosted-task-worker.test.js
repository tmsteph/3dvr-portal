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

test('signed prospect review is gated, tenant scoped, durable, draft-only and uses no transport', async () => {
  const { createHostedTaskHandler } = await import('../src/operator-runtime/hosted-task-handler.js');
  const dir = await mkdtemp(join(tmpdir(), 'operator-prospect-review-'));
  try {
    const path = join(dir, 'tasks.json');
    const store = new HostedTaskStore(path);
    await store.setBudget('sea:alice', 5);
    const prospect = JSON.stringify({ name: 'Fixture business', need: 'Intake automation', source: 'https://example.com/request' });
    const request = { action: 'submit', kind: 'prospect-review', prospect, idempotencyKey: 'prospect-test-123' };
    assert.equal((await store.submit('sea:alice', request, { reservationCents: 1 })).ok, false);
    let signed = request;
    const handler = createHostedTaskHandler({ store, origin: 'https://portal.3dvr.tech',
      limits: { reservationCents: 1, allowProspectReview: true },
      verify: async () => ({ ok: true, identity: { pub: 'alice', action: 'submit' }, verified: signed }) });
    async function submit(body) {
      const res = { setHeader() {}, end(text) { this.body = JSON.parse(text); } };
      await handler({ method: 'POST', url: '/tasks', body }, res);
      return res;
    }
    assert.equal((await submit({ ...request, prospect: prospect + ' ' })).statusCode, 401);
    const bad = { ...request, prospect: JSON.stringify({ name: 'x', need: 'y', source: 'file:///tmp/x' }) };
    signed = bad;
    assert.equal((await submit(bad)).statusCode, 400);
    signed = request;
    const created = await submit(request);
    assert.equal(created.statusCode, 202);
    assert.equal((await submit(request)).body.duplicate, true);
    const changed = { ...request, prospect: prospect.replace('Intake', 'Billing') };
    signed = changed;
    assert.equal((await submit(changed)).statusCode, 400);
    let calls = 0;
    const outcome = await runHostedTaskOnce(store, created.body.id, {
      allowProspectReview: true, fetchImpl: async () => { calls++; throw new Error('unexpected I/O'); }
    });
    assert.equal(outcome.completed, true);
    assert.equal(calls, 0);
    const restarted = new HostedTaskStore(path);
    const result = JSON.parse((await restarted.get('sea:alice', created.body.id)).result);
    assert.equal(result.workItem.id, created.body.id);
    assert.equal(result.workItem.metadata.stage, 'research');
    assert.equal(result.workItem.metadata.sourceVerified, false);
    assert.deepEqual(result.workItem.evidence, []);
    assert.equal(result.qualified, false);
    assert.equal(result.sent, false);
    assert.equal(result.approvalRequired, true);
    assert.equal(await restarted.get('sea:bob', created.body.id), null);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('local-only prospect reviews recycle capacity without releasing paid or legacy reservations', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'operator-prospect-accounting-'));
  try {
    const path = join(dir, 'tasks.json');
    const store = new HostedTaskStore(path);
    const tenant = 'pilot-a';
    await store.setBudget(tenant, 2);
    const limits = { reservationCents: 1, allowProspectReview: true };
    const request = { kind: 'prospect-review', prospect: JSON.stringify({
      name: 'Fixture', need: 'Booking', source: 'https://example.com/request'
    }) };
    const submit = key => store.submit(tenant, { ...request, idempotencyKey: key }, limits);
    const clean = { allowanceCents: 2, reservedCents: 0, accountedCents: 0, remainingCents: 2 };
    let transports = 0;
    for (let i = 0; i < 5; i++) {
      const { task } = await submit('local-review-' + i);
      assert.ok(task);
      assert.equal((await store.budget(tenant)).reservedCents, 1);
      assert.equal((await runHostedTaskOnce(store, task.id, {
        allowProspectReview: true, fetchImpl: async () => { transports++; throw new Error('unexpected I/O'); }
      })).completed, true);
      assert.deepEqual(await new HostedTaskStore(path).budget(tenant), clean);
      const completed = await store.get(tenant, task.id);
      assert.deepEqual(completed.usage, { accountedCents: 0, costBasis: 'local_only_v1' });
      assert.equal((await submit('local-review-' + i)).duplicate, true);
      assert.equal(await store.complete(task.id, 'replay', 'stale'), false);
    }
    assert.equal(transports, 0);
    const { task: cancelled } = await submit('local-cancel-1');
    const lease = await store.claim(cancelled.id);
    assert.equal(await store.reserveModelRequest(tenant, 1, { taskId: cancelled.id, leaseToken: lease.leaseToken }), null);
    assert.equal((await store.cancel(tenant, cancelled.id)).ok, true);
    assert.equal((await store.cancel(tenant, cancelled.id)).duplicate, true);
    assert.equal(await store.complete(cancelled.id, 'late', lease.leaseToken), false);
    assert.deepEqual(await store.budget(tenant), clean);
    const { task: failed } = await submit('local-recovery-1');
    for (let i = 0; i < 3; i++) {
      const claimed = await store.claim(failed.id);
      assert.ok(claimed);
      assert.equal(await store.recoverExpired(Date.now() + 61000), 1);
      assert.equal(await store.complete(failed.id, 'late', claimed.leaseToken), false);
      assert.equal((await store.budget(tenant)).reservedCents, i < 2 ? 1 : 0);
    }
    assert.equal((await store.get(tenant, failed.id)).status, 'failed');
    assert.deepEqual(await store.budget(tenant), clean);
    const { task: legacy } = await submit('local-legacy-1');
    // Simulate a queued record written before the local-only policy existed.
    store.transaction(db => { delete legacy.costPolicy; store.save(db, legacy); });
    assert.equal((await runHostedTaskOnce(store, legacy.id, { allowProspectReview: true })).completed, true);
    assert.equal((await store.budget(tenant)).accountedCents, 1);
    const { task: paid } = await store.submit(tenant, { kind: 'repo-status',
      repository: 'tmsteph/3dvr-portal', idempotencyKey: 'paid-review-1', costPolicy: 'local_only_v1' }, limits);
    const paidLease = await store.claim(paid.id);
    assert.equal(await store.complete(paid.id, 'fixture', paidLease.leaseToken), true);
    assert.deepEqual(await store.budget(tenant), { allowanceCents: 2, reservedCents: 0, accountedCents: 2, remainingCents: 0 });
    assert.equal((await submit('local-exhausted-1')).ok, false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
