import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import SEA from 'gun/sea.js';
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
