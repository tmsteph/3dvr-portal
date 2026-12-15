import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HostedTaskStore } from '../src/operator-runtime/hosted-task-store.js';

test('durable submit, tenant ownership, claim and restart recovery', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hosted-task-'));
  try {
    const path = join(dir, 'tasks.json');
    const store = new HostedTaskStore(path);
    await store.setBudget('pilot-a', 1);
    const request = { kind: 'repo-status', repository: 'tmsteph/3dvr-portal', idempotencyKey: 'durable-test-123' };
    const first = await store.submit('pilot-a', request, { reservationCents: 1 });
    assert.equal(first.ok, true);
    assert.equal((await store.submit('pilot-a', request, { reservationCents: 1 })).duplicate, true);
    assert.equal(await store.get('pilot-b', first.task.id), null);
    const running = await store.claim(first.task.id, 1);
    assert.equal(running.status, 'running');
    const restarted = new HostedTaskStore(path);
    assert.equal(await restarted.recoverExpired(Date.now() + 1000), 1);
    assert.equal((await restarted.get('pilot-a', first.task.id)).status, 'queued');
    const second = await restarted.claim(first.task.id);
    assert.equal(await restarted.complete(first.task.id, 'stale', running.leaseToken), false);
    assert.equal(await restarted.complete(first.task.id, 'read-only report', second.leaseToken), true);
    assert.equal((await store.get('pilot-a', first.task.id)).result, 'read-only report');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('model requests share durable task budget and cannot double-account or cross tenants', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hosted-model-reservation-'));
  try {
    const path = join(dir, 'tasks.json');
    const store = new HostedTaskStore(path);
    assert.equal(await store.reserveModelRequest('pilot-a', 1), null);
    await store.setBudget('pilot-a', 10);
    await store.setBudget('pilot-b', 10);
    for (const invalid of [0, -1, 1.5, '1', NaN, Infinity]) {
      assert.equal(await store.reserveModelRequest('pilot-a', invalid), null);
    }
    const request = { kind: 'repo-status', repository: 'tmsteph/3dvr-portal', idempotencyKey: 'shared-budget-123' };
    assert.equal((await store.submit('pilot-a', request, { reservationCents: 3 })).ok, true);
    const second = new HostedTaskStore(path);
    const attempts = await Promise.all([
      store.reserveModelRequest('pilot-a', 5),
      second.reserveModelRequest('pilot-a', 5)
    ]);
    assert.equal(attempts.filter(Boolean).length, 1);
    const reservation = attempts.find(Boolean);
    assert.equal(reservation.reservedCents, 5);
    const restarted = new HostedTaskStore(path);
    assert.deepEqual(await restarted.budget('pilot-a'), {
      allowanceCents: 10, reservedCents: 8, accountedCents: 0, remainingCents: 2
    });
    assert.equal(await restarted.accountModelRequest('pilot-b', reservation.id), false);
    assert.equal(await restarted.accountModelRequest('pilot-a', 'missing'), false);
    assert.equal(await restarted.accountModelRequest('pilot-a', reservation.id), true);
    assert.equal(await store.accountModelRequest('pilot-a', reservation.id), true);
    assert.deepEqual(await restarted.budget('pilot-a'), {
      allowanceCents: 10, reservedCents: 3, accountedCents: 5, remainingCents: 2
    });
    assert.equal((await restarted.budget('pilot-b')).remainingCents, 10);
    const uncertain = await restarted.reserveModelRequest('pilot-a', 2);
    assert.ok(uncertain.id);
    assert.notEqual(uncertain.id, reservation.id);
    assert.equal(await new HostedTaskStore(path).reserveModelRequest('pilot-a', 1), null);
    assert.equal((await restarted.submit('pilot-a', { ...request, idempotencyKey: 'shared-budget-456' },
      { reservationCents: 1 })).ok, false);
    assert.deepEqual(await restarted.budget('pilot-a'), {
      allowanceCents: 10, reservedCents: 5, accountedCents: 5, remainingCents: 0
    });
  } finally { await rm(dir, { recursive: true, force: true }); }
});
