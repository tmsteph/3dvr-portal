import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { reconcileOperatorCodeAction } from '../src/operator/api.js';
import { buildForgeCodeRequest } from '../operator/forge.js';
import { ownerGithubAction } from '../operator/actions.js';
import { forgeEditReceipt } from '../operator/forge-status.js';
import { runForgeWorkerOnce } from '../apps/agent/thomas-agent/node/operator-forge-worker.js';

test('self improvement flows through local Forge admission, one execution, receipt and replay', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'operator-self-improve-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const action = reconcileOperatorCodeAction({ reply: 'Ideas', action: { type: 'none' } }, { approved: true, authenticated: true }, 'self improve').action;
  const prepared = ownerGithubAction(action, { role: 'owner', permissions: ['github_write'] });
  const request = buildForgeCodeRequest(prepared.action);
  assert.equal(request.githubWriteRequested, false, 'the local request must not declare GitHub write intent');
  const id = 'operator-task-self-improve-fixture';
  const pub = 'fixture-owner-public-key';
  const record = { ...request, id, status: 'queued', createdAt: new Date(1_000_000).toISOString(), requestedBy: 'portal-operator', authPub: pub, authProof: 'synthetic-proof' };
  const fixtureProof = { scope: 'operator-forge-task', action: 'queue-code-change', taskId: id, pub, alias: 'fixture-owner', iat: 1_000_000, ...request };
  const stateDir = path.join(directory, 'receipts');
  const fixture = path.join(directory, 'logic.cjs');
  const regression = path.join(directory, 'regression.cjs');
  await writeFile(fixture, 'module.exports = (value) => value + 1;\n');
  await writeFile(regression, "require('node:assert/strict').equal(require('./logic.cjs')(0), 0);\n");
  const check = () => spawnSync(process.execPath, [regression], { encoding: 'utf8' }).status;
  let executions = 0;
  const patches = [];
  const makeRoot = () => ({
    map: () => ({ once: receive => receive(record, id) }),
    get: key => ({ put: (patch, ack) => { assert.equal(key, id); patches.push(patch); ack({ ok: true }); } })
  });
  const options = {
    now: 1_001_000, stateDir, onlyTaskId: id, rootNode: makeRoot(),
    env: { THREEDVR_OPERATOR_OWNER_PUBS: pub, THREEDVR_OPERATOR_PORTAL_REPO: directory },
    // Synthetic verification only: no real user keys, relay or model calls.
    verifyImpl: async () => fixtureProof,
    runAgentTaskImpl: async args => {
      executions++;
      assert.ok(args.includes('--workspace-write'));
      assert.equal(args[args.indexOf('--repo') + 1], directory);
      assert.equal(check(), 1, 'baseline fixture fails');
      await writeFile(fixture, 'module.exports = (value) => value;\n');
      assert.equal(check(), 0, 'candidate fixture passes');
      return { ok: true, result: { stdout: 'Local fixture logic.cjs: baseline regression failed; candidate regression passed (exit 0).' } };
    }
  };
  const [first] = await runForgeWorkerOnce(options);
  assert.equal(first.id, id);
  assert.equal(first.result.ok, true);
  assert.deepEqual(patches.map(p => p.status), ['running', 'completed']);
  assert.equal(executions, 1);
  const receiptFiles = await readdir(stateDir);
  assert.equal(receiptFiles.length, 1);
  const saved = JSON.parse(await readFile(path.join(stateDir, receiptFiles[0]), 'utf8'));
  assert.equal(saved.patch.status, 'completed');
  assert.match(forgeEditReceipt(saved.patch), /candidate regression passed/);
  // A fresh relay view still says queued: persisted execution receipt repairs it without rerunning.
  const [replay] = await runForgeWorkerOnce({ ...options, rootNode: makeRoot() });
  assert.equal(replay.result.recovered, true);
  assert.equal(executions, 1);
  assert.equal(patches.at(-1).status, 'completed');
});


test('local-only preparation refuses conflicting publication intent and preserves ordinary owner flow', () => {
  const owner = { role: 'owner', permissions: ['github_write'] };
  const normal = ownerGithubAction({ text: 'Fix the navbar.', repo: 'portal' }, owner);
  assert.equal(buildForgeCodeRequest(normal.action).githubWriteRequested, true);
  const conflicting = ownerGithubAction({ text: 'Fix the navbar and push to GitHub.', repo: 'portal', localOnly: true }, owner);
  assert.throws(() => buildForgeCodeRequest(conflicting.action), /local-only Forge task/);
});
