import test from 'node:test';
import assert from 'node:assert/strict';
import { createHostedPilotClient } from '../operator/hosted-pilot-client.js';

test('mobile client signs each action and task fields', async () => {
  const calls = [];
  const client = createHostedPilotClient({
    sign: async (scope, action, fields) => {
      calls.push({ scope, action, fields });
      return { authPub: 'alice.pub', authProof: 'signed-proof' };
    },
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      assert.equal(url, '/api/hosted-operator');
      assert.equal(init.credentials, 'same-origin');
      assert.equal(body.authPub, 'alice.pub');
      return { ok: true, json: async () => ({ status: body.action === 'status' ? 'completed' : 'queued' }) };
    }
  });
  assert.equal((await client.submit('tmsteph/3dvr-portal', 'request-key-123')).status, 'queued');
  assert.equal((await client.status('aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa')).status, 'completed');
  assert.deepEqual(calls.map(call => call.action), ['submit', 'status']);
  assert.equal(calls[0].scope, 'hosted-operator-task');
  assert.equal(calls[0].fields.repository, 'tmsteph/3dvr-portal');
  assert.equal(calls[1].fields.taskId, 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa');
});

test('mobile client refuses missing signed identity', async () => {
  const client = createHostedPilotClient({
    sign: async () => null,
    fetchImpl: async () => { throw new Error('must not send'); }
  });
  await assert.rejects(client.submit('tmsteph/3dvr-portal', 'request-key-123'), /sign_in_required/);
});

test('prospect client signs exact snapshot and read-only preview separately', async () => {
  const signed = [];
  const id = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
  const snapshot = JSON.stringify({ name: 'Example', need: 'One workflow', source: 'https://example.test/job' });
  const client = createHostedPilotClient({
    sign: async (scope, action, fields) => {
      signed.push({ scope, action, ...fields });
      return { authPub: 'alice.pub', authProof: 'signed-proof' };
    },
    fetchImpl: async (url, init) => {
      assert.equal(url, '/api/hosted-operator');
      const { authPub, authProof, ...body } = JSON.parse(init.body);
      assert.equal(authPub, 'alice.pub');
      assert.equal(authProof, 'signed-proof');
      assert.deepEqual({ scope: 'hosted-operator-task', ...body }, signed.at(-1));
      return { ok: true, json: async () => ({ status: body.action === 'submit' ? 'queued' : 'review_required' }) };
    }
  });
  assert.throws(() => client.submitProspect({}, 'key'), /prospect_snapshot_string_required/);
  assert.equal((await client.submitProspect(snapshot, 'prospect-key-123')).status, 'queued');
  assert.equal((await client.previewProspect(id)).status, 'review_required');
  assert.deepEqual(signed, [
    { scope: 'hosted-operator-task', action: 'submit', kind: 'prospect-review', prospect: snapshot, idempotencyKey: 'prospect-key-123' },
    { scope: 'hosted-operator-task', action: 'prospect-preview', taskId: id }
  ]);
  const denied = createHostedPilotClient({ sign: async () => null, fetchImpl: async () => assert.fail('unsigned network request') });
  await assert.rejects(denied.previewProspect(id), /sign_in_required/);
});
