import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runModelPrompt } from '../src/money-printer/moneyPrinterModelProvider.js';
import { HostedTaskStore, createModelCeilingPolicy } from '../src/operator-runtime/hosted-task-store.js';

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

test('server model authority binds tenant, exact request and trusted ceiling policy', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hosted-model-authority-'));
  try {
    const path = join(dir, 'tasks.json');
    const store = new HostedTaskStore(path);
    await store.setBudget('pilot-a', 7);
    await store.setBudget('pilot-b', 7);
    const observed = [];
    const policy = async request => {
      observed.push(request);
      return request.model === 'fixture-model' ? 4 : null;
    };
    assert.throws(() => store.modelCostAuthorityForTenant('bad tenant', policy), /invalid_model_cost_authority/);
    assert.throws(() => store.modelCostAuthorityForTenant('pilot-a', null), /invalid_model_cost_authority/);
    const authority = store.modelCostAuthorityForTenant('pilot-a', policy);
    const other = store.modelCostAuthorityForTenant('pilot-b', policy);
    const requestBody = JSON.stringify({ model: 'fixture-model', max_output_tokens: 2500, input: 'fixture' });
    for (const body of ['{', 'null', JSON.stringify({ model: 'wrong', max_output_tokens: 2500 }),
      JSON.stringify({ model: 'fixture-model' }), JSON.stringify({ model: 'fixture-model', max_output_tokens: 32769 })]) {
      assert.equal(await authority.reserve({ model: 'fixture-model', requestBody: body }), null);
    }
    assert.equal(observed.length, 0);
    assert.equal(await authority.reserve({ model: 'unknown', requestBody: JSON.stringify({
      model: 'unknown', max_output_tokens: 2500 }) }), null);
    const reservation = await authority.reserve({ model: 'fixture-model', requestBody, tenantId: 'pilot-b', ceilingCents: 1 });
    assert.equal(reservation.reservedCents, 4);
    assert.deepEqual(observed.at(-1), { model: 'fixture-model', requestBody });
    assert.equal(await authority.reserve({ model: 'fixture-model', requestBody }), null);
    assert.equal(await other.account({ id: reservation.id, tenantId: 'pilot-a' }), false);
    const restarted = new HostedTaskStore(path);
    const resumed = restarted.modelCostAuthorityForTenant('pilot-a', policy);
    assert.equal(await resumed.account({ id: reservation.id }), true);
    assert.equal(await resumed.account({ id: reservation.id }), true);
    assert.deepEqual(await restarted.budget('pilot-a'), {
      allowanceCents: 7, reservedCents: 0, accountedCents: 4, remainingCents: 3
    });
    assert.equal((await restarted.budget('pilot-b')).remainingCents, 7);
    const denied = restarted.modelCostAuthorityForTenant('pilot-b', async () => 0);
    assert.equal(await denied.reserve({ model: 'fixture-model', requestBody }), null);
    const unavailable = restarted.modelCostAuthorityForTenant('pilot-b', async () => { throw new Error('pricing unavailable'); });
    await assert.rejects(unavailable.reserve({ model: 'fixture-model', requestBody }), /pricing unavailable/);
    assert.equal((await restarted.budget('pilot-b')).remainingCents, 7);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('reviewed model price snapshots reserve a conservative full-context ceiling and reject add-ons', async () => {
  const snapshot = { model: 'fixture-pinned', maxBillableInputTokens: 100000,
    inputCentsPerMillion: 100, outputCentsPerMillion: 400, maxOutputTokens: 4096 };
  const policy = createModelCeilingPolicy([snapshot]);
  const request = { model: snapshot.model, input: 'fixture', instructions: 'fixture',
    store: false, max_output_tokens: 2500 };
  const quote = (req, model = snapshot.model) => policy({ model, requestBody: JSON.stringify(req) });
  assert.equal(quote(request), 11);
  assert.equal(quote({ ...request, max_output_tokens: 2501 }), 12);
  assert.equal(quote({ ...request, text: { format: { type: 'json_schema', name: 'fixture',
    strict: false, schema: { type: 'object' } } } }), 11);
  snapshot.inputCentsPerMillion = 1;
  assert.equal(quote(request), 11);
  for (const extra of [{ tools: [] }, { service_tier: 'priority' }, { previous_response_id: 'x' },
    { input: [{ type: 'input_image' }] }, { store: true }, { max_output_tokens: 4097 },
    { max_output_tokens: 15 }, { temperature: 3 }, { text: { format: { type: 'text' } } }]) {
    assert.equal(quote({ ...request, ...extra }), null);
  }
  assert.equal(quote(request, 'unknown'), null);
  assert.equal(quote({ ...request, model: 'unknown' }), null);
  assert.equal(createModelCeilingPolicy([])({ model: request.model, requestBody: JSON.stringify(request) }), null);
  assert.throws(() => createModelCeilingPolicy([snapshot, snapshot]), /invalid_model_price_snapshot/);
  assert.throws(() => createModelCeilingPolicy([{ ...snapshot, inputCentsPerMillion: 0 }]), /invalid_model_price_snapshot/);
  const huge = createModelCeilingPolicy([{ ...snapshot, maxBillableInputTokens: Number.MAX_SAFE_INTEGER,
    inputCentsPerMillion: Number.MAX_SAFE_INTEGER }]);
  assert.equal(huge({ model: request.model, requestBody: JSON.stringify(request) }), null);
  const dir = await mkdtemp(join(tmpdir(), 'hosted-priced-model-'));
  try {
    const store = new HostedTaskStore(join(dir, 'tasks.json'));
    await store.setBudget('pilot-a', 12);
    const authority = store.modelCostAuthorityForTenant('pilot-a', policy);
    const reservation = await authority.reserve({ model: request.model, requestBody: JSON.stringify(request) });
    assert.equal(reservation.reservedCents, 11);
    assert.equal(await authority.reserve({ model: request.model, requestBody: JSON.stringify(request) }), null);
    assert.equal(await authority.account({ id: reservation.id }), true);
    assert.deepEqual(await store.budget('pilot-a'), { allowanceCents: 12, reservedCents: 0,
      accountedCents: 11, remainingCents: 1 });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('actual model provider and durable authority share a ceiling across success, uncertainty and restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hosted-model-provider-'));
  try {
    const path = join(dir, 'tasks.json');
    const store = new HostedTaskStore(path);
    const model = 'fixture-pinned';
    const policy = createModelCeilingPolicy([{ model, maxBillableInputTokens: 100000,
      inputCentsPerMillion: 100, outputCentsPerMillion: 400, maxOutputTokens: 4096 }]);
    const env = { MONEY_PRINTER_AI_MODE: 'openai', OPENAI_API_KEY: 'fixture-not-real',
      MONEY_PRINTER_MAX_OUTPUT_TOKENS: '2500' };
    await store.setBudget('pilot-a', 22);
    await store.setBudget('pilot-b', 22);
    const options = { env, model, modelCostAuthority: store.modelCostAuthorityForTenant('pilot-a', policy) };
    let calls = 0;
    const result = await runModelPrompt('fixture only', { ...options, fetchImpl: async (_url, request) => {
      calls++;
      assert.equal(policy({ model, requestBody: request.body }), 11);
      assert.deepEqual(await new HostedTaskStore(path).budget('pilot-a'), {
        allowanceCents: 22, reservedCents: 11, accountedCents: 0, remainingCents: 11
      });
      return { ok: true, json: async () => ({ output_text: 'synthetic result' }) };
    } });
    assert.equal(result.text, 'synthetic result');
    assert.deepEqual(await store.budget('pilot-a'), {
      allowanceCents: 22, reservedCents: 0, accountedCents: 11, remainingCents: 11
    });
    await assert.rejects(runModelPrompt('uncertain fixture', { ...options, fetchImpl: async () => {
      calls++;
      throw new Error('synthetic network failure');
    } }), /synthetic network failure/);
    const restarted = new HostedTaskStore(path);
    assert.deepEqual(await restarted.budget('pilot-a'), {
      allowanceCents: 22, reservedCents: 11, accountedCents: 11, remainingCents: 0
    });
    const deniedFetch = async () => { calls++; throw new Error('unexpected provider I/O'); };
    await assert.rejects(runModelPrompt('exhausted fixture', { ...options,
      modelCostAuthority: restarted.modelCostAuthorityForTenant('pilot-a', policy), fetchImpl: deniedFetch
    }), /cost reservation denied/);
    await assert.rejects(runModelPrompt('unknown model fixture', { ...options, model: 'unknown',
      modelCostAuthority: restarted.modelCostAuthorityForTenant('pilot-b', policy), fetchImpl: deniedFetch
    }), /cost reservation denied/);
    assert.equal(calls, 2);
    assert.equal((await restarted.budget('pilot-b')).remainingCents, 22);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('lease-bound model authority denies cancelled, stale and other-tenant claims', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hosted-model-lease-'));
  try {
    const path = join(dir, 'tasks.json');
    const store = new HostedTaskStore(path);
    await store.setBudget('pilot-a', 20);
    await store.setBudget('pilot-b', 20);
    const request = { kind: 'repo-status', repository: 'tmsteph/3dvr-portal', idempotencyKey: 'lease-model-fixture' };
    const { task } = await store.submit('pilot-a', request, { reservationCents: 1 });
    const claim = await store.claim(task.id);
    const lease = { taskId: task.id, leaseToken: claim.leaseToken };
    const input = { model: 'fixture', requestBody: JSON.stringify({ model: 'fixture', max_output_tokens: 100 }) };
    const price = async () => 2;
    assert.throws(() => store.modelCostAuthorityForTenant('pilot-a', price, {}), /invalid_model_task_lease/);
    const authority = store.modelCostAuthorityForTenant('pilot-a', price, lease);
    assert.equal(await store.modelCostAuthorityForTenant('pilot-b', price, lease).reserve(input), null);
    const reserved = await authority.reserve(input);
    assert.equal(reserved.reservedCents, 2);
    const restarted = new HostedTaskStore(path);
    assert.equal(await restarted.recoverExpired(Date.now() + 61_000), 1);
    const retry = await restarted.claim(task.id);
    lease.leaseToken = retry.leaseToken;
    assert.equal(await authority.reserve(input), null);
    const cancelledDuringQuote = restarted.modelCostAuthorityForTenant('pilot-a', async () => {
      await restarted.cancel('pilot-a', task.id);
      return 2;
    }, lease);
    assert.equal(await cancelledDuringQuote.reserve(input), null);
    assert.equal(await authority.account({ id: reserved.id }), true);
    assert.deepEqual(await restarted.budget('pilot-a'), {
      allowanceCents: 20, reservedCents: 1, accountedCents: 2, remainingCents: 17
    });
    assert.equal((await restarted.budget('pilot-b')).remainingCents, 20);
    const second = await store.submit('pilot-a', { ...request, idempotencyKey: 'lease-model-expired' }, { reservationCents: 1 });
    const short = await store.claim(second.task.id, 1);
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(await store.modelCostAuthorityForTenant('pilot-a', price, {
      taskId: short.id, leaseToken: short.leaseToken
    }).reserve(input), null);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
