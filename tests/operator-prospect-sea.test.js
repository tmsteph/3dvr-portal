import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import SEA from 'gun/sea.js';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { createHostedPilotClient } from '../operator/hosted-pilot-client.js';
import api from '../src/operator-runtime/hosted-operator-api.js';
import { HostedTaskStore } from '../src/operator-runtime/hosted-task-store.js';
import { createHostedTaskHandler } from '../src/operator-runtime/hosted-task-handler.js';
import { runPilotWorkerOnce } from '../scripts/hosted-operator-worker.mjs';
import { workItemToAgentQueueRecord, queueRecordToWorkItem } from '../src/operator-runtime/task-queue-adapter.js';
import { workItemToRuntimeSidecar, mergeQueueRuntimeRecord } from '../src/operator-runtime/runtime-sidecar.js';

test('real SEA proof executes draft-only prospect review and signed readback in isolated store', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'operator-prospect-sea-'));
  const origin = 'https://operator.example.test';
  const path = join(dir, 'tasks.sqlite');
  const alice = await SEA.pair();
  const bob = await SEA.pair();
  const store = new HostedTaskStore(path);
  const limits = { reservationCents: 1, allowProspectReview: true };
  const handler = createHostedTaskHandler({ store, origin, limits });
  async function request(target, route, data, signer = alice, override = {}, proofFields = {}) {
    const payload = { ...data, scope: 'hosted-operator-task', pub: signer.pub, origin, iat: Date.now(), ...proofFields };
    const body = { ...data, authPub: signer.pub, authProof: await SEA.sign(payload, signer), ...override };
    const res = { setHeader() {}, end(raw) { this.body = JSON.parse(raw); } };
    await target({ method: 'POST', url: route, body }, res);
    return res;
  }
  try {
    await store.setBudget('sea:' + alice.pub, 5);
    // Public listing snapshot only: not a qualification or permission to contact.
    // No network access or live CRM writes in this test.
    const prospect = JSON.stringify({
      name: 'STL Sites',
      need: 'Freelance n8n automation for home service lead response',
      source: 'https://community.n8n.io/t/hiring-long-term-n8n-ai-voice-developer-for-a-us-home-services-agency-remote-freelance/336171'
    });
    const submit = { action: 'submit', kind: 'prospect-review', prospect, idempotencyKey: 'signed-prospect-001' };
    assert.equal((await request(handler, '/tasks', submit, alice, { authProof: '' })).statusCode, 401);
    assert.equal((await request(handler, '/tasks', submit, alice, { prospect: prospect + ' ' })).statusCode, 401);
    assert.equal((await request(handler, '/tasks', submit, alice, {}, { origin: 'https://wrong.example.test' })).statusCode, 401);
    assert.equal((await store.read()).length, 0);
    const accepted = await request(handler, '/tasks', submit);
    assert.equal(accepted.statusCode, 202);
    const id = accepted.body.id;
    assert.equal((await request(handler, '/tasks', submit)).body.id, id);
    assert.equal((await store.read()).length, 1);
    const status = { action: 'status', taskId: id };
    assert.equal((await request(handler, '/tasks/status', status, bob)).statusCode, 404);
    assert.equal((await request(handler, '/tasks/status', status)).body.status, 'queued');
    assert.equal((await runPilotWorkerOnce({ path })).completed, 0);
    let transports = 0;
    const executed = await runPilotWorkerOnce({ path, options: {
      allowProspectReview: true, fetchImpl: async () => { transports++; throw new Error('unexpected network'); }
    } });
    assert.equal(executed.completed, 1);
    assert.equal(transports, 0);
    const reopened = createHostedTaskHandler({ store: new HostedTaskStore(path), origin, limits });
    const receipt = await request(reopened, '/tasks/status', status);
    assert.equal(receipt.statusCode, 200);
    assert.equal(receipt.body.status, 'completed');
    const result = JSON.parse(receipt.body.result);
    assert.equal(result.workItem.id, id);
    assert.equal(result.workItem.metadata.stage, 'research');
    assert.equal(result.workItem.metadata.leadName, 'STL Sites');
    assert.equal(result.workItem.metadata.sourceVerified, false);
    assert.equal(result.workItem.metadata.nextFollowUpAt, null);
    assert.deepEqual(result.workItem.evidence, []);
    assert.equal(result.qualified, false);
    assert.equal(result.sent, false);
    assert.equal(result.approvalRequired, true);
    // Exercise the existing handoff contract without publishing to any live queue.
    const tenantId = 'sea:' + alice.pub;
    // Reuse the existing single-owner revenue ledger, in a disposable file.
    // The preview does not write a prospect, CRM outbox event or delivery.
    const { openLedger, createProspect, previewHostedProspectImport } =
      (await import('../apps/agent/thomas-agent/node/revenue-ledger.js')).default;
    const ledgerPath = join(dir, 'revenue.sqlite');
    const ledger = openLedger({ filePath: ledgerPath });
    const env = {
      HOSTED_OPERATOR_PILOT_ENABLED: 'true',
      HOSTED_OPERATOR_PILOT_STORE: path,
      HOSTED_OPERATOR_PILOT_ORIGIN: origin,
      HOSTED_OPERATOR_PROSPECT_PREVIEW_ENABLED: 'false',
      HOSTED_OPERATOR_PROSPECT_LEDGER_OWNER: tenantId,
      HOSTED_OPERATOR_PROSPECT_LEDGER_FILE: ledgerPath
    };
    const prior = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
    Object.assign(process.env, env);
    const previewRequest = { action: 'prospect-preview', taskId: id };
    const apiRoute = '/api/operator/hosted';
    try {
      assert.equal((await request(api, apiRoute, previewRequest)).statusCode, 404);
      process.env.HOSTED_OPERATOR_PROSPECT_PREVIEW_ENABLED = 'true';
      assert.equal((await request(api, apiRoute, previewRequest, alice, { authProof: '' })).statusCode, 401);
      assert.equal((await request(api, apiRoute, previewRequest, bob)).statusCode, 404);
      assert.equal((await request(api, apiRoute, previewRequest, alice, { taskId: '00000000-0000-0000-0000-000000000000' })).statusCode, 401);
      assert.equal((await request(api, apiRoute, previewRequest, alice, {}, { action: 'status' })).statusCode, 401);
      const absent = join(dir, 'absent.sqlite');
      process.env.HOSTED_OPERATOR_PROSPECT_LEDGER_FILE = absent;
      assert.equal((await request(api, apiRoute, previewRequest, bob)).statusCode, 404);
      assert.equal((await request(api, apiRoute, previewRequest)).statusCode, 503);
      await assert.rejects(access(absent), { code: 'ENOENT' });
      process.env.HOSTED_OPERATOR_PROSPECT_LEDGER_FILE = ledgerPath;
      const viaApi = await request(api, apiRoute, previewRequest);
      assert.equal(viaApi.statusCode, 200);
      assert.equal(viaApi.body.status, 'review_required');
      assert.equal(viaApi.body.sent, false);
      assert.equal(viaApi.body.approvalRequired, true);
      assert.equal(ledger.prepare('SELECT COUNT(*) AS count FROM prospects').get().count, 0);
    } finally {
      for (const key of Object.keys(prior)) {
        if (prior[key] === undefined) delete process.env[key];
        else process.env[key] = prior[key];
      }
    }
    try {
      // Exercise the actual self-host routing and browser client over loopback.
      // Start with an explicit, isolated environment, not inherited credentials.
      const reservation = createServer();
      reservation.listen(0, '127.0.0.1');
      await once(reservation, 'listening');
      const port = reservation.address().port;
      await new Promise(resolve => reservation.close(resolve));
      const endpoint = 'http://127.0.0.1:' + port + '/api/hosted-operator';
      const child = spawn(process.execPath, ['scripts/self-host-server.mjs'], {
        cwd: new URL('../', import.meta.url),
        env: {
          PATH: process.env.PATH, HOME: dir, NODE_ENV: 'test', HOST: '127.0.0.1',
          PORT: String(port), PORTAL_ROOT: dir, AUTOMATION_FUNNEL_DB: join(dir, 'funnel.sqlite'),
          ...env, HOSTED_OPERATOR_PROSPECT_PREVIEW_ENABLED: 'true',
          HOSTED_OPERATOR_PROSPECT_REVIEW_ENABLED: 'true',
          HOSTED_OPERATOR_PILOT_ACCOUNTING_READY: 'true', HOSTED_OPERATOR_PILOT_RESERVATION_CENTS: '1'
        },
        stdio: ['ignore', 'pipe', 'pipe']
      });
      const exited = once(child, 'exit');
      let output = '';
      child.stdout.on('data', data => { output += data; });
      child.stderr.on('data', data => { output += data; });
      try {
        for (let attempt = 0; attempt < 200 && !output.includes('listening on http://127.0.0.1:' + port); attempt++) {
          assert.equal(child.exitCode, null, output);
          await delay(50);
        }
        assert.ok(output.includes('listening on http://127.0.0.1:' + port), output);
        const makeClient = signer => createHostedPilotClient({
          endpoint,
          sign: async (scope, action, fields) => ({
            authPub: signer.pub,
            authProof: await SEA.sign({ ...fields, scope, action, pub: signer.pub, origin, iat: Date.now() }, signer)
          }),
          fetchImpl: async (url, init) => {
            assert.equal(url, endpoint);
            const response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(5000) });
            assert.equal(response.headers.get('cache-control'), 'no-store');
            return response;
          }
        });
        const client = makeClient(alice);
        const queued = await client.submitProspect(prospect, 'http-prospect-002');
        assert.equal(queued.status, 'queued');
        assert.notEqual(queued.id, id);
        assert.equal((await client.status(queued.id)).status, 'queued');
        assert.equal((await runPilotWorkerOnce({ path, options: {
          allowProspectReview: true, fetchImpl: async () => { transports++; throw new Error('unexpected network'); }
        } })).completed, 1);
        assert.equal(transports, 0);
        assert.equal((await client.status(queued.id)).status, 'completed');
        const httpPreview = await client.previewProspect(queued.id);
        assert.equal(httpPreview.status, 'review_required');
        assert.equal(httpPreview.candidate.name, 'STL Sites');
        assert.equal(httpPreview.sent, false);
        assert.equal(httpPreview.approvalRequired, true);
        await assert.rejects(makeClient(bob).previewProspect(queued.id), /not_found/);
        assert.equal(ledger.prepare('SELECT COUNT(*) AS count FROM prospects').get().count, 0);
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        await exited;
      }
      const args = { store: new HostedTaskStore(path), tenantId, ledgerOwnerTenantId: tenantId, taskId: id };
      assert.deepEqual(await previewHostedProspectImport(ledger, { ...args, ledgerOwnerTenantId: undefined }), { status: 'unauthorized' });
      assert.deepEqual(await previewHostedProspectImport(ledger, { ...args, tenantId: 'sea:' + bob.pub }), { status: 'unauthorized' });
      assert.deepEqual(await previewHostedProspectImport(ledger, { ...args, tenantId: 'sea:' + bob.pub, ledgerOwnerTenantId: 'sea:' + bob.pub }), { status: 'unavailable' });
      const preview = await previewHostedProspectImport(ledger, args);
      assert.equal(preview.status, 'review_required');
      assert.equal(preview.candidate.name, 'STL Sites');
      assert.equal(preview.qualified, false);
      assert.equal(preview.sent, false);
      assert.equal(preview.approvalRequired, true);
      assert.deepEqual(await previewHostedProspectImport(ledger, args), preview);
      assert.equal(ledger.prepare('SELECT COUNT(*) AS count FROM prospects').get().count, 0);
      const existing = createProspect(ledger, { name: 'Existing alias', sourceUrl: preview.candidate.sourceUrl + '?utm_source=test#details', contact: 'alias@example.test' });
      assert.equal((await previewHostedProspectImport(ledger, args)).status, 'duplicate_or_review');
      assert.equal(ledger.prepare('SELECT COUNT(*) AS count FROM prospects').get().count, 1);
      assert.equal(ledger.prepare('SELECT state FROM prospects WHERE id = ?').get(existing.prospect.id).state, 'prospect');
      for (const table of ['revenue_events', 'projection_outbox', 'delivery_attempts']) {
        assert.equal(ledger.prepare('SELECT COUNT(*) AS count FROM ' + table).get().count, 0);
      }
    } finally { ledger.close(); }
    const queue = workItemToAgentQueueRecord(result.workItem, { tenantId });
    assert.equal(queue.tenantId, tenantId);
    assert.equal(queue.status, 'review');
    assert.equal(queue.approvalStatus, 'required');
    const sidecar = workItemToRuntimeSidecar(result.workItem);
    const restored = queueRecordToWorkItem(mergeQueueRuntimeRecord(queue, sidecar));
    assert.equal(restored.state, 'waiting_human');
    assert.equal(restored.humanCheckpoint.status, 'required');
    assert.equal(restored.metadata.stage, 'research');
    assert.equal(restored.metadata.outreachDraft, result.draft);
    assert.equal(restored.intent, result.nextAction);
    assert.equal(restored.metadata.sent, false);
    assert.equal(restored.metadata.approvalRequired, true);
    assert.equal(restored.metadata.nextFollowUpAt, null);
    assert.deepEqual(restored.evidence, []);
    assert.equal((await request(reopened, '/tasks/status', status, bob)).statusCode, 404);
    assert.equal((await runPilotWorkerOnce({ path, options: { allowProspectReview: true } })).completed, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
