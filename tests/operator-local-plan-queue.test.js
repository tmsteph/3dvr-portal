import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import SEA from 'gun/sea.js';
import { createOperatorDispatchHandler, REMOTE_QUEUE_SCRIPT } from '../src/operator-runtime/dispatch.js';
import privateWorker from '../scripts/ops/operator-private-worker.cjs';
import queue from '../apps/agent/thomas-agent/node/agent-task-queue.js';
import sqlite from '../apps/agent/thomas-agent/node/task-queue-sqlite-store.js';
import modelConfig from '../operator-core/operator-core/dist/model/config.js';

// Integration fixture only: real signing, transport SQL, private worker selection,
// atomic claims and durable receipts; only the model HTTP response and executor
// hook are synthetic. This neither enables nor exercises a live local backend.
test('signed private queue round-trips a bounded model proposal without external actions', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'operator-local-plan-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const queueDb = join(dir, 'queue.sqlite');
  const opts = { queueStore: 'sqlite', queueDb, ownerAlias: '3dvr-managed',
    gunSync: false, workerCapabilities: 'codex', deviceId: 'fixture-worker' };
  sqlite.listTasks(opts); // initialize canonical schema
  const origin = 'https://operator.3dvr.tech';
  const pair = await SEA.pair();
  const outsider = await SEA.pair();
  const script = REMOTE_QUEUE_SCRIPT.replace(/if \[ -f .*?fi\n/, '')
    .replace('cd "$HOME/.3dvr/portal/apps/agent"', 'cd "' + dir + '"')
    .replace('/opt/node-v22/bin/node', process.execPath);
  const handler = createOperatorDispatchHandler({
    config: { THREEDVR_OPERATOR_OWNER_BINDINGS: JSON.stringify({ 'tmsteph@3dvr': pair.pub }) },
    run(input) {
      const proc = spawnSync('bash', ['-s', '--', Buffer.from(JSON.stringify(input)).toString('base64url')], {
        input: script, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir,
          THREEDVR_AGENT_QUEUE_STORE: 'sqlite', THREEDVR_AGENT_OWNER_ALIAS: '3dvr-managed',
          THREEDVR_AGENT_WORKER_CAPABILITIES: 'codex', THREEDVR_AGENT_QUEUE_DB: queueDb },
      });
      assert.equal(proc.status, 0, proc.stderr);
      return JSON.parse(proc.stdout);
    },
  });
  async function request(data, signer = pair) {
    const body = { ...data, authPub: signer.pub,
      authProof: await SEA.sign({ ...data, scope: 'operator-runtime-task', pub: signer.pub, origin, iat: Date.now() }, signer) };
    const res = { setHeader() {}, end(raw) { this.data = JSON.parse(raw); } };
    await handler({ method: 'POST', headers: { origin }, body }, res);
    return res;
  }
  const device = { device_id: 'fixture', kind: 'host_agent', display_name: 'Synthetic fixture',
    public_key: 'fixture', enrolled_at: new Date().toISOString(),
    trust: { status: 'healthy', last_seen_at: new Date().toISOString() },
    capabilities: [{ name: 'host.file.read', version: '1.0.0', risk: 'R0',
      args_schema: {}, preconditions: [], description: 'Propose a read; do not execute it' }] };
  const valid = [{ device_id: 'fixture', capability: 'host.file.read', args: { path: 'synthetic.txt' } }];
  let fixturePlan = valid;
  let modelCalls = 0;
  const server = createServer(async (req, res) => {
    modelCalls++;
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    assert.equal(req.url, '/api/chat');
    assert.equal(req.headers.authorization, undefined);
    assert.equal(body.options.num_predict, 256);
    res.end(JSON.stringify({ model: 'synthetic', done: true, done_reason: 'stop', eval_count: 12,
      message: { content: JSON.stringify(fixturePlan) } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const router = modelConfig.routerFromEnv({ OPERATOR_MODEL_LOCAL_ONLY: '1', OPERATOR_MODEL_PROVIDER: 'ollama',
    OPERATOR_MODEL_NAME: 'synthetic', OPERATOR_MODEL_BASE_URL: 'http://127.0.0.1:' + server.address().port });
  const workerQueue = {
    listTasks: options => queue.listTasks({ ...options, ...opts }),
    canWorkerRunTask: (record, options) => queue.canWorkerRunTask(record, { ...options, ...opts }),
    runQueuedTask: (record, options) => queue.runQueuedTask(record, {
      ...options, ...opts,
      runAgentTaskImpl: async () => {
        const result = await router.propose({ description: record.task, devices: [device] });
        return { ok: true, backend: 'fixture-local-planner', result: { stdout: JSON.stringify(result) } };
      },
    }),
  };
  const enqueue = { action: 'enqueue', requestId: 'fixture-plan-success', title: 'Draft a read-only plan',
    text: 'Propose a read-only action for the synthetic fixture. Do not execute.' };
  const first = await request(enqueue);
  assert.equal(first.statusCode, 202);
  assert.equal((await request(enqueue)).data.record.id, first.data.record.id);
  assert.equal(await privateWorker.runOnce(workerQueue), 1);
  const status = { action: 'status', requestId: enqueue.requestId };
  const receipt = await request(status);
  assert.equal(receipt.statusCode, 200);
  assert.equal(receipt.data.record.status, 'completed');
  assert.equal(receipt.data.record.workerDeviceId, 'fixture-worker');
  assert.equal(JSON.parse(receipt.data.record.resultText).provider_id, 'ollama:synthetic');
  assert.deepEqual(JSON.parse(receipt.data.record.resultText).proposals[0].args, valid[0].args);
  assert.equal((await request(status, outsider)).statusCode, 403);
  assert.equal(await privateWorker.runOnce(workerQueue), 0);
  assert.equal(modelCalls, 1);

  fixturePlan = [{ device_id: 'fixture', capability: 'message.send', args: {} }];
  const bad = { ...enqueue, requestId: 'fixture-plan-failure' };
  assert.equal((await request(bad)).statusCode, 202);
  assert.equal(await privateWorker.runOnce(workerQueue), 1);
  const failed = await request({ action: 'status', requestId: bad.requestId });
  assert.equal(failed.data.record.status, 'failed');
  assert.match(failed.data.record.error, /not granted/);
  assert.equal(await privateWorker.runOnce(workerQueue), 0);
  assert.equal(modelCalls, 2);
});
