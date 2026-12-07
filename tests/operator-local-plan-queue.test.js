import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { buildOperatorDelegatedTask } from '../operator/delegate-task.js';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import SEA from 'gun/sea.js';
import { createOperatorDispatchHandler, REMOTE_QUEUE_SCRIPT } from '../src/operator-runtime/dispatch.js';
import privateWorker from '../scripts/ops/operator-private-worker.cjs';
import queue from '../apps/agent/thomas-agent/node/agent-task-queue.js';
import sqlite from '../apps/agent/thomas-agent/node/task-queue-sqlite-store.js';

// Isolated integration: real signed dispatch, SQLite, native private worker and
// local-plan adapter. Only the loopback model response is synthetic.
test('signed private queue round-trips a bounded model proposal without external actions', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'operator-local-plan-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const queueDb = join(dir, 'queue.sqlite');
  const opts = { queueStore: 'sqlite', queueDb, ownerAlias: '3dvr-managed',
    gunSync: false, workerCapabilities: 'codex,local-plan', deviceId: 'fixture-worker' };
  sqlite.listTasks(opts); // initialize canonical schema
  const origin = 'https://operator.3dvr.tech';
  const pair = await SEA.pair();
  const outsider = await SEA.pair();
  const script = REMOTE_QUEUE_SCRIPT.replace(/if \[ -f .*?fi\n/, '')
    .replace('cd "$HOME/.3dvr/portal/apps/agent"', 'cd "' + dir + '"')
    .replace('/opt/node-v22/bin/node', process.execPath);
  let queueCalls = 0;
  const config = { THREEDVR_OPERATOR_LOCAL_PLAN_ENABLED: '1', THREEDVR_OPERATOR_OWNER_BINDINGS: JSON.stringify({ 'tmsteph@3dvr': pair.pub }) };
  const handler = createOperatorDispatchHandler({
    config,
    run(input) {
      queueCalls++;
      const proc = spawnSync('bash', ['-s', '--', Buffer.from(JSON.stringify(input)).toString('base64url')], {
        input: script, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir,
          THREEDVR_AGENT_QUEUE_STORE: 'sqlite', THREEDVR_AGENT_OWNER_ALIAS: '3dvr-managed',
          THREEDVR_AGENT_WORKER_CAPABILITIES: 'codex,local-plan', THREEDVR_OPERATOR_LOCAL_PLAN_ENABLED: '1', THREEDVR_AGENT_QUEUE_DB: queueDb },
      });
      assert.equal(proc.status, 0, proc.stderr);
      return JSON.parse(proc.stdout);
    },
  });
  // Bind the real signed handler to a scratch loopback HTTP listener.
  // This fixture adapter mirrors JSON parsing, not the production router.
  const dispatchServer = createServer(async (req, res) => {
    try {
      if (req.url !== '/api/operator-task') {
        res.writeHead(404).end();
        return;
      }
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 1024 * 1024) {
          res.writeHead(413).end();
          return;
        }
        chunks.push(chunk);
      }
      try {
        req.body = bytes ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: false }));
        return;
      }
      await handler(req, res);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  await new Promise(resolve => dispatchServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => {
    dispatchServer.close(resolve);
    dispatchServer.closeAllConnections();
  }));
  const fixtureEndpoint = 'http://127.0.0.1:' + dispatchServer.address().port + '/api/operator-task';
  let endpoint = fixtureEndpoint;
  async function post(raw, requestOrigin = origin) {
    const response = await fetch(endpoint, {
      method: 'POST', headers: { origin: requestOrigin, 'Content-Type': 'application/json' },
      body: raw, redirect: 'error', signal: AbortSignal.timeout(15000),
    });
    return { statusCode: response.status, data: await response.json(), headers: response.headers };
  }
  async function request(data, signer = pair) {
    const body = { ...data, authPub: signer.pub,
      authProof: await SEA.sign({ ...data, scope: 'operator-runtime-task', pub: signer.pub, origin, iat: Date.now() }, signer) };
    const result = await post(JSON.stringify(body));
    assert.equal(result.headers.get('cache-control'), 'private, no-store');
    return result;
  }
  const valid = [{ device_id: 'business-draft', capability: 'business.draft', args: { text: 'Synthetic proposal only' } }];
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
  const env = { THREEDVR_OPERATOR_LOCAL_PLAN_ENABLED: '1', OPERATOR_MODEL_LOCAL_ONLY: '1',
    OPERATOR_MODEL_PROVIDER: 'ollama', OPERATOR_MODEL_NAME: 'synthetic',
    OPERATOR_MODEL_BASE_URL: 'http://127.0.0.1:' + server.address().port, OPERATOR_MODEL_FALLBACK: '' };
  const old = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  Object.assign(process.env, env);
  t.after(() => { for (const [k,v] of Object.entries(old)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  } });
  const workerQueue = {
    listTasks: options => queue.listTasks({ ...options, ...opts }),
    canWorkerRunTask: (record, options) => queue.canWorkerRunTask(record, { ...options, ...opts }),
    runQueuedTask: (record, options) => queue.runQueuedTask(record, { ...options, ...opts }),
  };
  const enqueue = { action: 'enqueue_local_plan', requestId: 'fixture-plan-success', title: 'Draft a read-only plan',
    text: 'Propose a read-only action for the synthetic fixture. Do not execute.' };
  // Prove both denials occur before touching the actual queue transport.
  assert.equal((await post('{')).statusCode, 400);
  assert.equal((await post(JSON.stringify(enqueue), 'https://example.invalid')).statusCode, 403);
  const unsigned = await post(JSON.stringify(enqueue));
  assert.equal(unsigned.statusCode, 401);
  assert.equal(unsigned.headers.get('cache-control'), 'private, no-store');
  assert.equal((await request(enqueue, outsider)).statusCode, 403);
  assert.equal(queueCalls, 0);
  assert.equal(sqlite.listTasks(opts).length, 0);
  const taskId = 'operator-http-' + createHash('sha256').update(pair.pub).digest('hex').slice(0,24) + '-' + enqueue.requestId;
  const digest = createHash('sha256').update(buildOperatorDelegatedTask(enqueue, {id:taskId,tenantAlias:'operator-owner'}).record.task).digest('hex');
  const grant = { prospectId: taskId, sourceUrl: 'https://example.invalid/listing/fixture', taskDigest:digest };
  config.THREEDVR_OPERATOR_DRAFT_GRANTS = JSON.stringify({ [taskId]: {...grant,taskDigest:'0'.repeat(64)} });
  assert.equal((await request(enqueue)).statusCode, 403);
  assert.equal(queueCalls, 0);
  config.THREEDVR_OPERATOR_DRAFT_GRANTS = JSON.stringify({ [taskId]: grant });
  // Run the genuine self-host router for the successful end-to-end path.
  // Only SSH is substituted: the shim accepts the exact production command
  // and script, then runs the same scratch SQLite transport as above.
  // No ambient environment, SSH keys, executable search path or real host.
  const transportLog = join(dir, 'transport.log');
  await writeFile(transportLog, '');
  const shim = `#!${process.execPath}
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
assert.deepEqual(args.slice(0,-1), ['-o','BatchMode=yes','-o','ConnectTimeout=8','fixture.invalid','bash','-s','--']);
assert.equal(fs.readFileSync(0,'utf8'), ${JSON.stringify(REMOTE_QUEUE_SCRIPT)});
fs.appendFileSync(${JSON.stringify(transportLog)}, 'call\\n');
const result = spawnSync('/bin/bash', ['-s','--',args.at(-1)], {
  input: ${JSON.stringify(script)}, encoding: 'utf8', env: { ...process.env, PATH:'/usr/bin:/bin' }
});
process.stdout.write(result.stdout || '');
process.stderr.write(result.stderr || '');
process.exit(result.status ?? 1);
`;
  await writeFile(join(dir, 'ssh'), shim, { mode: 0o700 });
  const reservation = createServer();
  await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve));
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const nativeOrigin = 'http://127.0.0.1:' + port;
  const serverUrl = new URL('../scripts/self-host-server.mjs', import.meta.url).href;
  // Force the non-root command selection only inside this fixture child so
  // even a root-run test cannot invoke the absolute runuser binary.
  const child = spawn(process.execPath, ['--input-type=module', '-e',
    'process.getuid = () => 1000; await import(' + JSON.stringify(serverUrl) + ');'], {
    cwd: dir, stdio: ['ignore','pipe','pipe'], env: {
      PATH: dir, HOME: dir, TMPDIR: dir, PORTAL_ROOT: dir,
      PORT: String(port), HOST: '127.0.0.1', PORTAL_RATE_LIMIT_DB: ':memory:',
      NAMES_REGISTRY_PATH: join(dir,'names.json'), SAMPLE_SITES_PATH: join(dir,'samples.json'),
      AUTOMATION_FUNNEL_DB: join(dir,'funnel.sqlite'), LEAD_LEAK_AUDIT_DB: join(dir,'audit.sqlite'),
      THREEDVR_AGENT_QUEUE_STORE: 'sqlite', THREEDVR_AGENT_OWNER_ALIAS: '3dvr-managed',
      THREEDVR_AGENT_WORKER_CAPABILITIES: 'codex,local-plan', THREEDVR_AGENT_QUEUE_DB: queueDb,
      THREEDVR_OPERATOR_TASK_SSH_HOST: 'fixture.invalid', ...config,
    }
  });
  const exited = once(child, 'exit');
  let output = '';
  child.stdout.on('data', value => { output += value; });
  child.stderr.on('data', value => { output += value; });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
  });
  for (let i = 0; i < 200 && !output.includes('listening on ' + nativeOrigin); i++) {
    assert.equal(child.exitCode, null, output);
    assert.equal(child.signalCode, null, output);
    await delay(50);
  }
  assert.ok(output.includes('listening on ' + nativeOrigin), output);
  const health = await fetch(nativeOrigin + '/__3dvr-health', { signal: AbortSignal.timeout(5000) });
  assert.equal((await health.json()).operatorApi, 'native');
  endpoint = nativeOrigin + '/api/operator-task';
  const malformed = await post('{');
  assert.equal(malformed.statusCode, 400);
  assert.equal(malformed.headers.get('cache-control'), 'private, no-store');
  assert.equal((await post(JSON.stringify(enqueue), 'https://example.invalid')).statusCode, 403);
  assert.equal((await post(JSON.stringify(enqueue))).statusCode, 401);
  assert.equal((await request(enqueue, outsider)).statusCode, 403);
  assert.equal(await readFile(transportLog, 'utf8'), '');
  assert.equal(sqlite.listTasks(opts).length, 0);
  const first = await request(enqueue);
  assert.equal(first.data.record.id, taskId);
  const grantDb = new DatabaseSync(queueDb, {readOnly:true});
  try {
    const saved = grantDb.prepare('SELECT * FROM operator_draft_grants WHERE task_id=?').get(taskId);
    assert.equal(saved.prospect_id, taskId);
    assert.equal(saved.source_url, grant.sourceUrl);
    assert.equal(saved.task_digest, digest);
    assert.equal(saved.revoked_at, null);
  } finally { grantDb.close(); }
  assert.equal(first.statusCode, 202);
  assert.equal((await request(enqueue)).data.record.id, first.data.record.id);
  // Generic queue upserts must not inherit trusted signed provenance or
  // replace a signed payload. Imports must not erase signed provenance.
  const original = sqlite.readTask(first.data.record.id, opts);
  const replacement = { ...original, task: 'Forged replacement',
    updatedAt: new Date(Date.now() + 60000).toISOString() };
  assert.throws(() => sqlite.writeTask(replacement, opts), /native claim lifecycle/);
  assert.equal(sqlite.importTask(replacement, opts), false);
  assert.deepEqual(sqlite.readTask(first.data.record.id, opts), original);
  assert.throws(() => sqlite.writeTask({...original,id:taskId+'-forged'}, {...opts,queueSource:'operator-http'}), /provenance is reserved/);
  // Same identity cannot silently change backends.
  assert.equal((await request({...enqueue,action:'enqueue'})).statusCode,503);
  process.env.THREEDVR_OPERATOR_LOCAL_PLAN_ENABLED = '0';
  assert.equal(await privateWorker.runOnce(workerQueue), 0);
  assert.equal(modelCalls, 0);
  process.env.THREEDVR_OPERATOR_LOCAL_PLAN_ENABLED = '1';
  // A crashed local-plan worker must not strand a signed draft forever.
  // A live claim remains untouched; only an expired server-originated
  // proposal-only claim is recoverable by the native private worker.
  const abandoned = sqlite.claimTask(first.data.record.id, 'fixture-abandoned',
    'crashed-worker', Date.now() + 60000, Date.now(), opts);
  assert.ok(abandoned);
  assert.equal(await privateWorker.runOnce(workerQueue), 0);
  assert.equal(modelCalls, 0);
  assert.equal(sqlite.renewClaim(first.data.record.id, 'fixture-abandoned', Date.now() - 1, opts), true);
  assert.equal(await privateWorker.runOnce(workerQueue), 1);
  const status = { action: 'status', requestId: enqueue.requestId };
  const receipt = await request(status);
  assert.equal(receipt.statusCode, 200);
  assert.equal(receipt.data.record.status, 'completed');
  assert.equal(receipt.data.record.workerDeviceId, 'fixture-worker');
  assert.equal(JSON.parse(receipt.data.record.resultText).provider_id, 'ollama:synthetic');
  assert.deepEqual(JSON.parse(receipt.data.record.resultText).proposals[0].args, valid[0].args);
  assert.equal(JSON.parse(receipt.data.record.resultText).executed_actions, 0);
  assert.equal(JSON.parse(receipt.data.record.resultText).human_review_required, true);
  assert.equal((await request(status, outsider)).statusCode, 403);
  assert.equal(await privateWorker.runOnce(workerQueue), 0);
  assert.equal(modelCalls, 1);
  // A fresh signed retry after completion must return the stored result,
  // not create a second task or trigger inference again. Inspect the same
  // persisted SQLite row separately from the signed status response.
  const retry = await request(enqueue);
  assert.equal(retry.statusCode, 202);
  assert.equal(retry.data.record.id, first.data.record.id);
  assert.equal(retry.data.record.status, 'completed');
  assert.equal(retry.data.record.resultText, receipt.data.record.resultText);
  const persisted = sqlite.readTask(first.data.record.id, opts);
  assert.equal(persisted.status, 'completed');
  assert.equal(persisted.workerDeviceId, 'fixture-worker');
  assert.equal(persisted.resultText, receipt.data.record.resultText);
  assert.ok(Number.isFinite(Date.parse(persisted.startedAt)));
  assert.ok(Date.parse(persisted.updatedAt) >= Date.parse(persisted.startedAt));
  assert.equal(sqlite.listTasks(opts).length, 1);
  assert.equal(await privateWorker.runOnce(workerQueue), 0);
  assert.equal(modelCalls, 1);

  // Exercise the server-only handoff using the grant persisted at signed
  // admission, not a grant supplied by the consumer. No production caller.
  const ledgerDb = join(dir, 'revenue.sqlite');
  const gunStore = join(dir, 'crm-store');
  const req = createRequire(import.meta.url);
  const handoff = `
    const [mode, gunModule, ledgerModule, revenueWorkerModule, draftModule, workerModule, ledgerPath, gunPath, queuePath, taskJson, expectedDigest] = process.argv.slice(1);
    const assert = require('node:assert/strict');
    const ledger = require(ledgerModule);
    const revenueWorker = require(revenueWorkerModule);
    const { consumeDraftReceipt } = require(draftModule);
    const { runOnce, createDraftReconciler } = require(workerModule);
    const task = JSON.parse(taskJson);
    const proposal = JSON.parse(task.resultText);
    assert.equal(task.status, 'completed');
    assert.equal(proposal.proposal_only, true);
    assert.equal(proposal.human_review_required, true);
    assert.equal(proposal.executed_actions, 0);
    const gun = require(gunModule)({
      peers: [], axe: false, multicast: false, ws: false,
      localStorage: false, stats: false, file: gunPath,
    });
    const crmRoot = gun.get('3dvr-crm');
    const touchRoot = gun.get('3dvr-portal').get('crm-touch-log');
    const db = ledger.openLedger({ filePath: ledgerPath });
    const input = { id: task.id, name: 'Synthetic signed prospect', contact: 'signed-prospect@example.invalid', sourceUrl: 'https://example.invalid/listing/fixture' };
    assert.equal(expectedDigest.length, 64);
    const read = node => new Promise(resolve => node.once(resolve));
    (async () => {
      let result;
      let receiptCalls = 0;
      // Run the existing scheduled revenue worker against the same temporary
      // ledger, with an explicit no-send configuration and isolated Gun roots.
      // A fresh trigger on replay tests the outbox rather than the run cache.
      assert.equal(process.env.THREEDVR_REVENUE_LEDGER_FILE, ledgerPath);
      assert.equal(process.env.THREEDVR_REVENUE_DELIVERY_ENABLED, '0');
      assert.equal(process.env.THREEDVR_CRM_PROJECTION_ENABLED, '1');
      let sendCalls = 0;
      const workerOptions = {
        send: async () => { sendCalls++; throw new Error('Unexpected delivery'); },
        crm: { writeOptions: { crmRoot, touchRoot, timeoutMs: 4000 } },
      };
      const projectViaWorker = async phase => {
        const trigger = 'fixture:' + mode + ':' + phase;
        const run = await revenueWorker.run(trigger, workerOptions);
        assert.equal(run.status, 'succeeded');
        assert.equal(run.replayed, false);
        const summary = JSON.parse(run.summary_json);
        assert.equal(summary.mode, 'no-send-canary');
        assert.equal(summary.sends, 0);
        assert.equal(summary.delivery.disabled, true);
        assert.equal(summary.inbox.scanned, 0);
        assert.equal(sendCalls, 0);
        const replay = await revenueWorker.run(trigger, workerOptions);
        assert.equal(replay.id, run.id);
        assert.equal(replay.replayed, true);
        return summary.crm;
      };
      const reconcile = createDraftReconciler({ queueDb: queuePath, ledgerDb: ledgerPath,
        consumeDraftReceipt(...args) { receiptCalls++; return consumeDraftReceipt(...args); },
      });
      const idleQueue = { listTasks: () => [], runQueuedTask: () => { throw new Error('Unexpected inference replay'); } };
      let summary;
      const tick = async () => {
        assert.equal(await runOnce(idleQueue, { reconcileDrafts: () => { summary = reconcile(); } }), 0);
        return summary;
      };
      if (mode === 'write' || mode === 'replay') {
        if (mode === 'write') {
          assert.throws(() => consumeDraftReceipt(db, task.id, { queueDb: queuePath }), /Verified prospect binding/);
          assert.deepEqual(await tick(), { attempted: 1, drafted: 0, replayed: 0, failed: 1 });
        }
        const created = ledger.createProspect(db, input);
        assert.equal(created.prospect.id, task.id);
        assert.equal(created.created, mode === 'write');
        const verified = ledger.transitionProspect(db, {
          prospectId: task.id, toState: 'verified', idempotencyKey: task.id + ':verified',
        });
        assert.equal(verified.replayed, mode === 'replay');
        const first = await projectViaWorker('verified');
        assert.equal(first.succeeded, mode === 'write' ? 1 : 0);
        assert.throws(() => consumeDraftReceipt(db, { taskId:task.id, capability:'revenue.draft' }, { queueDb: queuePath }), /Explicit server draft grant/);
        assert.throws(() => consumeDraftReceipt(db, task.id + '-missing', { queueDb: queuePath }), /Explicit server draft grant/);
        // Default idle worker does not consume a grant; explicit reconciliation
        // retries a completed receipt without another inference or external send.
        assert.equal(await runOnce(idleQueue), 0);
        assert.equal(ledger.getProspect(db, task.id).state, mode === 'write' ? 'verified' : 'drafted');
        assert.deepEqual(await tick(), { attempted: 1, drafted: mode === 'write' ? 1 : 0,
          replayed: mode === 'replay' ? 1 : 0, failed: 0 });
        assert.deepEqual(await tick(), { attempted: 1, drafted: 0, replayed: 1, failed: 0 });
        assert.equal(receiptCalls, mode === 'write' ? 2 : 1);
        // The failed first attempt is retried, but a validated durable event
        // no longer takes a queue writer reservation on each idle tick.
        assert.deepEqual(await tick(), { attempted: 1, drafted: 0, replayed: 1, failed: 0 });
        assert.equal(receiptCalls, mode === 'write' ? 2 : 1);
        // A competing revocation must not commit during the ledger handoff.
        const { DatabaseSync } = require('node:sqlite');
        const revoker = new DatabaseSync(queuePath);
        let observedLock = false;
        try {
          revoker.exec('PRAGMA busy_timeout = 0');
          const checkedDb = {
            exec: sql => db.exec(sql),
            prepare(sql) {
              if (!observedLock) {
                observedLock = true;
                assert.throws(() => revoker.prepare('UPDATE operator_draft_grants SET revoked_at=? WHERE task_id=?')
                  .run('fixture-race', task.id), /locked|busy/i);
              }
              return db.prepare(sql);
            },
          };
          var drafted = consumeDraftReceipt(checkedDb, task.id, { queueDb: queuePath });
          assert.equal(observedLock, true);
          // The reservation must be released after a completed handoff.
          revoker.exec('BEGIN IMMEDIATE; ROLLBACK');
        } finally { revoker.close(); }
        assert.equal(drafted.replayed, true);
        if (mode === 'write') {
          // Disabled projection leaves the draft durable without touching CRM.
          const pending = ledger.pendingProjections(db);
          assert.equal(pending.length, 1);
          assert.equal(pending[0].attempts, 0);
          process.env.THREEDVR_CRM_PROJECTION_ENABLED = '0';
          let writeCalls = 0;
          const blockedOptions = { ...workerOptions, crm: { write: async () => {
            writeCalls++;
            throw new Error('Unexpected disabled projection');
          } } };
          const disabled = await revenueWorker.run('fixture:disabled', blockedOptions);
          assert.equal(disabled.status, 'succeeded');
          assert.equal(JSON.parse(disabled.summary_json).crm.disabled, true);
          assert.equal(writeCalls, 0);
          assert.equal(ledger.pendingProjections(db)[0].attempts, 0);
          process.env.THREEDVR_CRM_PROJECTION_ENABLED = '1';

          // A partial acknowledgement fails the run and retains the outbox row.
          const partialOptions = { ...workerOptions, crm: { write: async () => {
            writeCalls++;
            return { records: 1, touches: 0, errors: [] };
          } } };
          const failed = await revenueWorker.run('fixture:partial-ack', partialOptions);
          assert.equal(failed.status, 'failed');
          const failedSummary = JSON.parse(failed.summary_json);
          assert.equal(failedSummary.sends, 0);
          assert.equal(failedSummary.crm.failed, 1);
          assert.deepEqual(failedSummary.crm.errors, ['crm_projection_unacknowledged']);
          const retained = ledger.pendingProjections(db);
          assert.equal(retained.length, 1);
          assert.equal(retained[0].id, pending[0].id);
          assert.equal(retained[0].status, 'failed');
          assert.equal(retained[0].attempts, 1);
          const failedReplay = await revenueWorker.run('fixture:partial-ack', workerOptions);
          assert.equal(failedReplay.id, failed.id);
          assert.equal(failedReplay.status, 'failed');
          assert.equal(failedReplay.replayed, true);
          assert.equal(writeCalls, 1);
          assert.equal(sendCalls, 0);
          // The fresh trigger below drains the same row using real Gun.
        }
        const second = await projectViaWorker('drafted');
        assert.deepEqual(second, { attempted: mode === 'write' ? 1 : 0,
          succeeded: mode === 'write' ? 1 : 0, failed: 0, errors: [] });
        assert.equal(ledger.pendingProjections(db).length, 0);
        assert.equal(db.prepare('SELECT attempts FROM projection_outbox WHERE event_id = ?').get(drafted.event.id).attempts, 2);
        result = { eventId: drafted.event.id };
      } else {
        const event = db.prepare('SELECT * FROM revenue_events WHERE idempotency_key = ?').get(task.id + ':drafted');
        const payload = JSON.parse(event.payload_json);
        assert.equal(event.prospect_id, task.id);
        assert.equal(payload.operatorTaskId, task.id);
        assert.equal(payload.workerDeviceId, task.workerDeviceId);
        assert.equal(payload.humanReviewRequired, true);
        assert.deepEqual(payload.proposal, proposal.proposals[0]);
        const [record, touch] = await Promise.all([
          read(crmRoot.get('agent-lead-signed-prospect-example-invalid')),
          read(touchRoot.get('revenue-event-' + event.id)),
        ]);
        assert.equal(record?.canonicalEventId, event.id);
        assert.equal(record?.canonicalState, 'drafted');
        assert.equal(record?.status, 'Lead');
        assert.equal(touch?.recordId, record.id);
        assert.equal(touch?.type, 'note');
        assert.equal(touch?.touchType, 'state_transition');
        assert.equal(touch?.id, 'revenue-event-' + event.id);
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM prospects').get().n, 1);
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM revenue_events').get().n, 2);
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM delivery_attempts').get().n, 0);
        assert.equal(ledger.pendingProjections(db).length, 0);
        assert.equal(db.prepare("SELECT COUNT(*) AS n FROM revenue_runs WHERE status = 'succeeded'").get().n, 5);
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM revenue_runs').get().n, 6);
        result = { eventId: event.id, state: record.canonicalState, externalSends: 0 };
      }
      db.close();
      console.log('HANDOFF_RESULT ' + JSON.stringify(result));
      setTimeout(() => process.exit(0), 250);
    })().catch(error => { console.error(error); process.exit(1); });
  `;
  const runHandoff = mode => {
    const child = spawnSync(process.execPath, ['-e', handoff, mode, req.resolve('gun'),
      req.resolve('../apps/agent/thomas-agent/node/revenue-ledger'),
      req.resolve('../apps/agent/thomas-agent/node/revenue-worker'),
      req.resolve('../apps/agent/thomas-agent/node/operator-revenue-draft'),
      req.resolve('../scripts/ops/operator-private-worker.cjs'),
      ledgerDb, gunStore, queueDb, JSON.stringify(persisted),
      req('../apps/agent/thomas-agent/node/operator-revenue-draft').taskDigest(original.task)], {
      cwd: dir, encoding: 'utf8', timeout: 15000, env: {
        PATH: process.env.PATH || '', THREEDVR_REVENUE_LEDGER_FILE: ledgerDb,
        THREEDVR_REVENUE_DELIVERY_ENABLED: '0', THREEDVR_CRM_PROJECTION_ENABLED: '1',
      },
    });
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stderr + child.stdout);
    const line = child.stdout.split('\n').find(value => value.startsWith('HANDOFF_RESULT '));
    assert.ok(line, child.stdout + child.stderr);
    return JSON.parse(line.slice('HANDOFF_RESULT '.length));
  };
  const written = runHandoff('write');
  assert.deepEqual(runHandoff('replay'), written);
  assert.deepEqual(runHandoff('read'), { eventId: written.eventId, state: 'drafted', externalSends: 0 });

  fixturePlan = [{ device_id: 'business-draft', capability: 'message.send', args: {} }];
  const bad = { ...enqueue, requestId: 'fixture-plan-failure', draftGrant: grant };
  const badEnqueue = await request(bad);
  assert.equal(badEnqueue.statusCode, 202);
  const verifyGrantDb = new DatabaseSync(queueDb, {readOnly:true});
  try {
    assert.equal(verifyGrantDb.prepare('SELECT COUNT(*) AS n FROM operator_draft_grants').get().n, 1);
    assert.equal(verifyGrantDb.prepare('SELECT * FROM operator_draft_grants WHERE task_id=?').get(badEnqueue.data.record.id), undefined);
  } finally { verifyGrantDb.close(); }
  assert.equal(await privateWorker.runOnce(workerQueue), 1);
  const failed = await request({ action: 'status', requestId: bad.requestId });
  assert.equal(failed.data.record.status, 'failed');
  assert.match(failed.data.record.error, /not granted/);
  assert.equal(await privateWorker.runOnce(workerQueue), 0);
  assert.equal(modelCalls, 2);
  // A missing/invalid local model never falls through to a paid backend.
  const noFallback = { ...enqueue, requestId: 'fixture-plan-no-fallback' };
  assert.equal((await request(noFallback)).statusCode, 202);
  process.env.OPERATOR_MODEL_FALLBACK = 'api';
  assert.equal(await privateWorker.runOnce(workerQueue), 1);
  const rejected = await request({ action: 'status', requestId: noFallback.requestId });
  assert.equal(rejected.data.record.status, 'failed');
  assert.match(rejected.data.record.error, /no fallback/);
  assert.equal(modelCalls, 2);

  // Two workers can list the same signed task before either claims it.
  // Use the actual SQLite queue to claim it between listing and execution.
  const raced = await request({ ...enqueue, requestId: 'fixture-plan-claim-race' });
  assert.equal(raced.statusCode, 202);
  const racedId = raced.data.record.id;
  let reconciled = 0;
  const competingQueue = {
    ...workerQueue,
    async runQueuedTask(record, options) {
      assert.equal(record.id, racedId);
      assert.ok(sqlite.claimTask(record.id, 'fixture-winning-claim',
        'other-worker', Date.now() + 60000, Date.now(), opts));
      const result = await workerQueue.runQueuedTask(record, options);
      assert.equal(result.skipped, true);
      assert.match(result.reason, /claimed by another worker/);
      return result;
    },
  };
  assert.equal(await privateWorker.runOnce(competingQueue, {
    reconcileDrafts: () => { reconciled++; },
  }), 0);
  assert.equal(reconciled, 1);
  assert.equal(sqlite.readTask(racedId, opts).status, 'running');
  assert.equal(modelCalls, 2);
  assert.equal(await privateWorker.runOnce(workerQueue), 0);
  // Release the fixture winner's slot via its own token before the next
  // unrelated test. This does not fabricate a successful planner receipt.
  const racedRecord = sqlite.readTask(racedId, opts);
  assert.ok(sqlite.finishTask(racedId, 'fixture-winning-claim', {
    ...racedRecord, status: 'skipped', updatedAt: new Date().toISOString(),
    resultText: '', resultSummary: 'Synthetic claim race cleanup',
  }, opts));

  // Do not widen recovery to uncertain Codex execution.
  const codex = await request({ ...enqueue, action: 'enqueue', requestId: 'fixture-uncertain-codex' });
  assert.equal(codex.statusCode, 202);
  assert.ok(sqlite.claimTask(codex.data.record.id, 'fixture-codex-abandoned',
    'crashed-worker', Date.now() - 1, Date.now(), opts));
  assert.equal(await privateWorker.runOnce(workerQueue), 0);
  assert.equal(sqlite.readTask(codex.data.record.id, opts).status, 'running');
  assert.equal(modelCalls, 2);

  // A private-looking ID is not proof of signed admission. A local or
  // imported row with that prefix must not become a trusted draft receipt.
  process.env.OPERATOR_MODEL_FALLBACK = '';
  const spoofId = 'operator-http-fixture-untrusted-local';
  sqlite.writeTask({ ...persisted, id: spoofId, status: 'queued',
    resultText: '', resultSummary: '', workerDeviceId: '',
    updatedAt: new Date().toISOString() }, { ...opts, queueSource: 'gun' });
  const spoof = sqlite.readTask(spoofId, opts);
  assert.equal(spoof.queueSource, 'gun');
  assert.match(queue.canWorkerRunTask(spoof, opts).reason, /signed HTTP queue provenance/);
  assert.equal(await privateWorker.runOnce(workerQueue), 0);
  const skipped = await queue.runQueuedTask(spoof, opts);
  assert.equal(skipped.skipped, true);
  assert.equal(sqlite.readTask(spoofId, opts).status, 'queued');
  // Defense in depth: even a caller lying about provenance cannot make
  // the executor accept the actual claimed row from the untrusted store.
  const forged = await queue.runQueuedTask({ ...spoof, queueSource: 'operator-http' }, opts);
  assert.equal(forged.ok, false);
  assert.match(forged.error, /not an eligible signed draft/);
  assert.equal(sqlite.readTask(spoofId, opts).status, 'failed');
  // A signed request must not adopt an unrelated pre-existing local row
  // even when its task text and backend match the legitimate request.
  const collisionRequest = { ...enqueue, requestId: 'fixture-plan-collision' };
  const collisionId = first.data.record.id.slice(0, -enqueue.requestId.length) + collisionRequest.requestId;
  sqlite.writeTask({ ...persisted, id: collisionId, status: 'completed' }, { ...opts, queueSource: 'gun' });
  assert.equal((await request(collisionRequest)).statusCode, 503);
  assert.equal((await request({ action: 'status', requestId: collisionRequest.requestId })).statusCode, 503);
  assert.equal(sqlite.readTask(collisionId, opts).queueSource, 'gun');
  assert.equal(modelCalls, 2);
  // A grant cannot be retroactively attached to an existing ordinary task.
  const badId = badEnqueue.data.record.id;
  // Remaining mutation tests need mutable grant configuration; the genuine
  // router above already exercised enqueue, worker receipt, replay and CRM.
  assert.ok((await readFile(transportLog, 'utf8')).includes('call\n'));
  endpoint = fixtureEndpoint;
  config.THREEDVR_OPERATOR_DRAFT_GRANTS = JSON.stringify({ [badId]: grant });
  assert.equal((await request(bad)).statusCode, 503);
  // A historic exact receipt is a replay, not an attempt to regress a
  // prospect after human suppression. A first-time stale receipt must fail.
  const ledger = req('../apps/agent/thomas-agent/node/revenue-ledger');
  const draft = req('../apps/agent/thomas-agent/node/operator-revenue-draft');
  const advanced = ledger.openLedger({filePath:ledgerDb});
  try {
    ledger.transitionProspect(advanced, {prospectId:taskId, toState:'suppressed',
      idempotencyKey:taskId + ':suppressed'});
    const historical = draft.consumeDraftReceipt(advanced, taskId, {queueDb});
    assert.equal(historical.replayed, true);
    assert.equal(historical.event.id, written.eventId);
    assert.equal(historical.prospect.state, 'suppressed');
    const reconcile = privateWorker.createDraftReconciler({queueDb, ledgerDb, consumeDraftReceipt:draft.consumeDraftReceipt});
    assert.deepEqual(reconcile(), {attempted:1, drafted:0, replayed:1, failed:0});
    assert.equal(ledger.getProspect(advanced, taskId).state, 'suppressed');
    assert.equal(advanced.prepare('SELECT COUNT(*) AS n FROM revenue_events').get().n, 3);
    assert.equal(advanced.prepare('SELECT COUNT(*) AS n FROM projection_outbox').get().n, 3);
    assert.equal(advanced.prepare('SELECT COUNT(*) AS n FROM delivery_attempts').get().n, 0);
  } finally { advanced.close(); }
  const stale = ledger.openLedger({filePath:join(dir, 'stale-receipt.sqlite')});
  try {
    ledger.createProspect(stale, {id:taskId, name:'Synthetic stale prospect',
      contact:'stale@example.invalid', sourceUrl:grant.sourceUrl});
    ledger.transitionProspect(stale, {prospectId:taskId, toState:'verified', idempotencyKey:'stale:verified'});
    ledger.transitionProspect(stale, {prospectId:taskId, toState:'suppressed', idempotencyKey:'stale:suppressed'});
    assert.throws(() => draft.consumeDraftReceipt(stale, taskId, {queueDb}), /Prospect expected state changed/);
    assert.equal(ledger.getProspect(stale, taskId).state, 'suppressed');
    assert.equal(stale.prepare('SELECT COUNT(*) AS n FROM revenue_events').get().n, 2);
    assert.equal(stale.prepare('SELECT COUNT(*) AS n FROM projection_outbox').get().n, 2);
  } finally { stale.close(); }
  // Fixture-only revocation: a revoked persisted row cannot be consumed.
  const revokeDb = new DatabaseSync(queueDb);
  try {
    revokeDb.prepare('UPDATE operator_draft_grants SET revoked_at=? WHERE task_id=?').run(new Date().toISOString(), taskId);
  } finally { revokeDb.close(); }
  const db = ledger.openLedger({filePath:ledgerDb});
  try {
    assert.throws(() => draft.consumeDraftReceipt(db, taskId, {queueDb}), /Explicit server draft grant/);
    const reconcile = privateWorker.createDraftReconciler({queueDb, ledgerDb, consumeDraftReceipt:draft.consumeDraftReceipt});
    assert.deepEqual(reconcile(), {attempted:0, drafted:0, replayed:0, failed:0});
    assert.throws(() => privateWorker.createDraftReconciler({queueDb, ledgerDb:queueDb, consumeDraftReceipt:draft.consumeDraftReceipt}), /distinct existing/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM revenue_events').get().n, 3);
  } finally { db.close(); }
});
