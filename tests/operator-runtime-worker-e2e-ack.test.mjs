import test from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import SEA from 'gun/sea.js';
import { runOperatorRuntimeE2E, prepareOperatorRuntimeE2E } from '../scripts/operator-runtime-worker-e2e.mjs';

// Synthetic transport only: never contacts the live portal or uses real credentials.
const pair = await SEA.pair();
const baseEnv = {
  OPERATOR_RUNTIME_E2E_RUN_AUTHORIZED: '1',
  OPERATOR_RUNTIME_E2E_ISOLATED_URL: 'http://127.0.0.1:8787',
  OPERATOR_RUNTIME_E2E_SEA_PAIR: JSON.stringify(pair),
  OPERATOR_RUNTIME_E2E_OWNER_PUB: pair.pub,
  OPERATOR_RUNTIME_E2E_REQUEST_ID: 'operator-e2e-12345678123412341234123456789012',
  OPERATOR_RUNTIME_E2E_EXPECTED_WORKER_DEVICE_ID: 'synthetic-worker',
  OPERATOR_RUNTIME_E2E_TIMEOUT_MS: '1000'
};
const expectedTaskIdPrefix = `operator-http-${createHash('sha256').update(pair.pub).digest('hex').slice(0,24)}-`;
const expectedRequestDigest = createHash('sha256').update(JSON.stringify({
  text: 'What is 6 multiplied by 7? Respond with only the integer answer, without explanation. Do not access networks, files, accounts, or external services; do not make changes.',
  title: 'Signed Operator execution canary'
})).digest('hex');
const receipt = { id: `${expectedTaskIdPrefix}operator-e2e-12345678123412341234123456789012`,
  status: 'completed', startedAt: '2026-10-27T12:00:00Z',
  completedAt: '2026-10-27T12:00:01Z', workerDeviceId: 'synthetic-worker', operatorRequestDigest: expectedRequestDigest, resultText: '42' };

function fakeResponse(status, result) {
  return { status, json: async () => result };
}
function simulate({ env = baseEnv, admission = fakeResponse(202, {ok:true}),
  preflight = fakeResponse(404, {ok:false, missing:true}),
  statuses = [fakeResponse(200, {ok:true, record:receipt})], expectedDigest = expectedRequestDigest,
  statusDelayMs = 0 } = {}) {
  const requests = [];
  const logs = [];
  // Keep the injected admission clock on the same epoch as the receipt fixtures.
  let clock = Date.parse(receipt.startedAt);
  let statusIndex = 0;
  let admissionSeen = false;
  const fetchImpl = async (_url, options) => {
    assert.equal(_url, 'http://127.0.0.1:8787/api/operator-task');
    assert.equal(options.redirect, 'error');
    const body = JSON.parse(options.body);
    const signed = await SEA.verify(body.authProof, pair.pub);
    assert.equal(signed.action, body.action);
    assert.equal(signed.requestId, body.requestId);
    assert.equal(signed.scope, 'operator-runtime-task');
    assert.equal(signed.origin, 'https://portal.3dvr.tech');
    requests.push({action:body.action, requestId:body.requestId});
    if (body.action === 'enqueue') {
      admissionSeen = true;
      assert.equal(signed.text, body.text);
      assert.equal(signed.title, body.title);
      assert.equal(createHash('sha256').update(JSON.stringify({text: body.text, title: body.title})).digest('hex'), expectedDigest);
      assert.doesNotMatch(body.text, /\b42\b/, 'canary prompt must not supply the expected answer');
      return admission;
    }
    if (!admissionSeen) return preflight;
    const status = statuses[Math.min(statusIndex++, statuses.length - 1)];
    const payload = await status.json();
    clock += statusDelayMs;
    return fakeResponse(status.status, {...payload, requestId: payload.requestId ?? body.requestId});
  };
  const run = () => runOperatorRuntimeE2E({ env, fetchImpl, log: message => logs.push(message),
    now: () => clock, sleep: async ms => {clock += ms;} });
  return { run, requests, logs };
}

test('prepare-only preselects the exact pinned task without a signing secret or network call', () => {
  const logs = [];
  const env = { OPERATOR_RUNTIME_E2E_OWNER_PUB: pair.pub,
    OPERATOR_RUNTIME_E2E_REQUEST_ID: baseEnv.OPERATOR_RUNTIME_E2E_REQUEST_ID };
  const plan = prepareOperatorRuntimeE2E({ env, log: message => logs.push(message) });
  assert.equal(plan.requestId, env.OPERATOR_RUNTIME_E2E_REQUEST_ID);
  assert.equal(plan.expectedTaskId, receipt.id);
  assert.ok(logs.includes(`E2E_EXPECTED_TASK_ID=${receipt.id}`));
  assert.ok(logs.includes('E2E_NETWORK_REQUESTS=0'));
  assert.ok(logs.every(line => !line.includes(pair.priv)));
});

test('live canary refuses missing or malformed preselected IDs before any request', async () => {
  for (const id of ['', 'short', 'operator-e2e-unsafe space']) {
    const probe = simulate({ env: { ...baseEnv, OPERATOR_RUNTIME_E2E_REQUEST_ID: id } });
    await assert.rejects(probe.run(), /Preselected Operator E2E request ID/);
    assert.equal(probe.requests.length, 0);
  }
});

test('reused or uncertain preselected ID cannot masquerade as fresh execution', async () => {
  for (const preflight of [
    fakeResponse(200, {ok:true, record:receipt}),
    fakeResponse(503, {ok:false}),
    fakeResponse(404, {ok:false, missing:false})
  ]) {
    const probe = simulate({ preflight });
    await assert.rejects(probe.run(), /freshness cannot be verified/);
    assert.deepEqual(probe.requests.map(r => r.action), ['status']);
    assert.ok(!probe.logs.includes('E2E_PASS=true'));
  }
});

test('default-off authorization makes no external request', async () => {
  const probe = simulate({env:{...baseEnv, OPERATOR_RUNTIME_E2E_RUN_AUTHORIZED:'0'}});
  await assert.rejects(probe.run(), /explicit run and cost authorization/);
  assert.equal(probe.requests.length, 0);
});

test('missing or mismatched signing identity fails before any request', async () => {
  for (const env of [
    {...baseEnv, OPERATOR_RUNTIME_E2E_SEA_PAIR:''},
    {...baseEnv, OPERATOR_RUNTIME_E2E_OWNER_PUB:'wrong'}
  ]) {
    const probe = simulate({env});
    await assert.rejects(probe.run(), /identity/);
    assert.equal(probe.requests.length, 0);
  }
});

test('signed enqueue followed by signed status requires durable completion receipt', async () => {
  const probe = simulate();
  const result = await probe.run();
  assert.equal(result.receipt.status, 'completed');
  assert.deepEqual(probe.requests.map(r => r.action), ['status', 'enqueue', 'status']);
  assert.equal(probe.requests[0].requestId, probe.requests[1].requestId);
  assert.ok(probe.logs.includes('E2E_PASS=true'));
  assert.ok(probe.logs.includes('E2E_SCOPE=signed_runtime_only'));
  assert.ok(probe.logs.includes('E2E_CRM_READBACK=not_tested'));
  assert.ok(!probe.logs.some(line => /E2E_CRM_READBACK=(passed|true|verified)/.test(line)));
  assert.ok(probe.logs.every(line => !line.includes(pair.priv)));
});

test('uncertain admission only polls same ID and never re-enqueues', async () => {
  const probe = simulate({admission:fakeResponse(503,{ok:false,error:'uncertain'})});
  await probe.run();
  assert.deepEqual(probe.requests.map(r => r.action), ['status','enqueue','status']);
});

test('missing timestamps or worker attribution cannot pass', async () => {
  for (const missing of [{...receipt,startedAt:''},{...receipt,workerDeviceId:''},{...receipt,resultText:''}]) {
    const probe = simulate({statuses:[fakeResponse(200,{ok:true,record:missing})]});
    await assert.rejects(probe.run(), /durable, attributable/);
  }
});

test('stale or future completion timestamps cannot pass a fresh signed admission', async () => {
  for (const record of [
    {...receipt, startedAt:'2026-10-26T12:00:00Z', completedAt:'2026-10-26T12:00:01Z'},
    {...receipt, startedAt:'2026-10-27T12:00:06Z', completedAt:'2026-10-27T12:00:07Z'},
    {...receipt, startedAt:'2026-10-27T12:00:00Z', completedAt:'2026-10-27T12:01:00Z'}
  ]) {
    const probe = simulate({statuses:[fakeResponse(200,{ok:true,record})]});
    await assert.rejects(probe.run(), /fresh admission time window/);
    assert.deepEqual(probe.requests.map(r => r.action), ['status','enqueue','status']);
    assert.ok(!probe.logs.includes('E2E_PASS=true'));
  }
});

test('mismatched task ID or request ID cannot count as completed execution', async () => {
  for (const response of [
    fakeResponse(200, {ok:true, record:{...receipt,id:'operator-http-unrelated'}}),
    fakeResponse(200, {ok:true, requestId:'different-request-id', record:receipt})
  ]) {
    const probe = simulate({statuses:[response]});
    await assert.rejects(probe.run(), /mismatched task receipt/);
    assert.deepEqual(probe.requests.map(r => r.action), ['status','enqueue','status']);
    assert.ok(!probe.logs.includes('E2E_PASS=true'));
  }
});

test('incorrect result is not accepted as a successful canary', async () => {
  const probe = simulate({statuses:[fakeResponse(200, {ok:true,record:{...receipt,resultText:'41'}})]});
  await assert.rejects(probe.run(), /expected canary answer/);
  assert.ok(!probe.logs.includes('E2E_PASS=true'));
});

test('an incidental 42 in a non-answer cannot falsely pass the signed canary', async () => {
  const probe = simulate({statuses:[fakeResponse(200, {ok:true,record:{
    ...receipt, resultText:'The expected number might be 42, but I did not perform the task.'
  }})]});
  await assert.rejects(probe.run(), /expected canary answer/);
  assert.ok(!probe.logs.includes('E2E_PASS=true'));
});

test('invalid signed status protocol fails immediately rather than timing out', async () => {
  for (const response of [
    fakeResponse(400, {ok:false,error:'invalid task request'}),
    fakeResponse(405, {ok:false,error:'method not allowed'}),
    fakeResponse(422, {ok:false,error:'invalid signed status'}),
    fakeResponse(200, {ok:false}),
    fakeResponse(200, {ok:true})
  ]) {
    const probe = simulate({statuses:[response]});
    await assert.rejects(probe.run(), /Signed status protocol rejected the request/);
    assert.deepEqual(probe.requests.map(r => r.action), ['status','enqueue','status']);
    assert.ok(!probe.logs.includes('E2E_PASS=true'));
  }
});

test('404 after uncertain admission can recover without duplicate enqueue', async () => {
  const probe = simulate({
    env:{...baseEnv, OPERATOR_RUNTIME_E2E_TIMEOUT_MS:'5000'},
    admission:fakeResponse(503,{ok:false,error:'uncertain'}),
    statuses:[fakeResponse(404,{ok:false,missing:true}),fakeResponse(200,{ok:true,record:receipt})]
  });
  await probe.run();
  assert.deepEqual(probe.requests.map(r => r.action), ['status','enqueue','status','status']);
  assert.ok(probe.logs.includes('E2E_PASS=true'));
});

test('rejected admission fails without status polling', async () => {
  const probe = simulate({admission:fakeResponse(403,{ok:false})});
  await assert.rejects(probe.run(), /HTTP 403/);
  assert.deepEqual(probe.requests.map(r => r.action), ['status','enqueue']);
});


test('public, missing or malformed transport targets cannot send a signed request', async () => {
  for (const target of ['', 'https://portal.3dvr.tech', 'https://operator.3dvr.tech',
    'http://127.0.0.1:8787@portal.3dvr.tech', 'http://127.0.0.1:8787/path',
    'http://127.0.0.1:65536', 'http://localhost:8787']) {
    const probe = simulate({env:{...baseEnv, OPERATOR_RUNTIME_E2E_ISOLATED_URL:target}});
    await assert.rejects(probe.run(), /Explicit isolated loopback URL required/);
    assert.equal(probe.requests.length, 0);
  }
});

test('completed canaries with blank attribution, errors or truncated results cannot pass', async () => {
  for (const patch of [
    {workerDeviceId:'   '}, {workerDeviceId:123},
    {error:'worker failed'}, {resultTruncated:true},
    {resultSummaryTruncated:true}
  ]) {
    const probe = simulate({statuses:[fakeResponse(200,{ok:true,record:{...receipt,...patch}})]});
    await assert.rejects(probe.run(), /durable, attributable/);
    assert.ok(!probe.logs.includes('E2E_PASS=true'));
  }
});

test('missing or mismatched exact command digest cannot pass even with the expected answer', async () => {
  for (const digest of [undefined, '', 'a'.repeat(64)]) {
    const probe = simulate({statuses:[fakeResponse(200,{ok:true,record:{...receipt,operatorRequestDigest:digest}})]});
    await assert.rejects(probe.run(), /exact signed command digest/);
    assert.ok(!probe.logs.includes('E2E_PASS=true'));
  }
});


test('missing or noncanonical expected worker ID refuses admission before network requests', async () => {
  for (const id of [undefined, '', '   ', ' synthetic-worker', 'synthetic-worker ', 123]) {
    const probe = simulate({env:{...baseEnv, OPERATOR_RUNTIME_E2E_EXPECTED_WORKER_DEVICE_ID:id}});
    await assert.rejects(probe.run(), /Explicit expected isolated worker device ID/);
    assert.equal(probe.requests.length, 0);
    assert.ok(!probe.logs.includes('E2E_PASS=true'));
  }
});

test('wrong worker cannot pass even with the correct task, digest and answer', async () => {
  for (const workerDeviceId of ['different-worker', 'synthetic-worker ', 'Synthetic-worker']) {
    const probe = simulate({statuses:[fakeResponse(200,{ok:true,record:{...receipt,workerDeviceId}})]});
    await assert.rejects(probe.run(), /expected isolated worker device ID/);
    assert.deepEqual(probe.requests.map(r => r.action), ['status','enqueue','status']);
    assert.ok(!probe.logs.includes('E2E_PASS=true'));
  }
});


test('unsupported canary mode fails before transport', async () => {
  const probe = simulate({env:{...baseEnv, OPERATOR_RUNTIME_E2E_MODE:'arbitrary-prompt'}});
  await assert.rejects(probe.run(), /Unsupported Operator E2E mode/);
  assert.equal(probe.requests.length, 0);
});

const fixture = {
  name: 'Synthetic buyer ' + baseEnv.OPERATOR_RUNTIME_E2E_REQUEST_ID,
  sourceUrl: 'https://example.com/operator-canary/' + baseEnv.OPERATOR_RUNTIME_E2E_REQUEST_ID,
  summary: 'Synthetic request for workflow reliability review'
};
const prospectDigest = createHash('sha256').update(JSON.stringify({
  text: 'From this fictional listing, extract a JSON object with exactly name, sourceUrl, summary (all strings). Buyer: ' + fixture.name + '. Listing URL: ' + fixture.sourceUrl + '. Request: ' + fixture.summary + '. Return only JSON. Do not access networks, files, accounts, or external services; do not make changes or contact anyone.',
  title: 'Signed synthetic prospect canary'
})).digest('hex');
const prospectEnv = {...baseEnv, OPERATOR_RUNTIME_E2E_MODE:'synthetic-prospect'};
const prospectReceipt = {...receipt, operatorRequestDigest:prospectDigest,
  resultText:JSON.stringify(fixture), resultTruncated:false};

test('synthetic prospect canary returns exact importer expectations, not CRM evidence', async () => {
  const probe = simulate({env:prospectEnv, expectedDigest:prospectDigest,
    statuses:[fakeResponse(200,{ok:true,record:prospectReceipt})]});
  const result = await probe.run();
  assert.equal(result.mode,'synthetic-prospect');
  assert.deepEqual(result.candidateExpectation, {
    taskId:receipt.id, requestDigest:prospectDigest,
    workerDeviceId:'synthetic-worker', requestedAt:receipt.startedAt.replace('Z','.000Z')
  });
  assert.equal(result.syntheticSource.url,fixture.sourceUrl);
  assert.match(result.syntheticSource.evidence,/not a genuine prospect/);
  assert.deepEqual(probe.requests.map(r=>r.action),['status','enqueue','status']);
  assert.ok(probe.logs.includes('E2E_CRM_READBACK=not_tested'));
});

test('synthetic prospect rejects altered, extra, missing or truncated result fields', async () => {
  for (const patch of [
    {resultText:JSON.stringify({...fixture, sourceUrl:'https://example.com/other'})},
    {resultText:JSON.stringify({...fixture, paid:true})},
    {resultText:JSON.stringify({name:fixture.name, sourceUrl:fixture.sourceUrl})},
    {resultText:'',resultSummary:JSON.stringify(fixture)},
    {resultTruncated:undefined}
  ]) {
    const probe = simulate({env:prospectEnv, expectedDigest:prospectDigest,
      statuses:[fakeResponse(200,{ok:true,record:{...prospectReceipt,...patch}})]});
    await assert.rejects(probe.run(),/exact synthetic prospect/);
    assert.ok(!probe.logs.includes('E2E_PASS=true'));
  }
});


test('a completion returned at or after the polling deadline is not a successful bounded canary', async () => {
  for (const statusDelayMs of [1000, 1001, 15000]) {
    const probe = simulate({ statusDelayMs });
    await assert.rejects(probe.run(), /Signed task did not complete/);
    assert.deepEqual(probe.requests.map(r => r.action), ['status', 'enqueue', 'status']);
    assert.ok(!probe.logs.includes('E2E_PASS=true'));
  }
  const beforeDeadline = simulate({ statusDelayMs: 999 });
  await beforeDeadline.run();
  assert.ok(beforeDeadline.logs.includes('E2E_PASS=true'));
});


test('worker veto skip is terminal and does not consume the polling deadline', async () => {
  const probe = simulate({
    env: {...baseEnv, OPERATOR_RUNTIME_E2E_TIMEOUT_MS: '10000'},
    statuses: [fakeResponse(200, {ok:true, record:{...receipt, status:'skipped'}})]
  });
  await assert.rejects(probe.run(), /last state: skipped/);
  assert.deepEqual(probe.requests.map(r => r.action), ['status','enqueue','status']);
  assert.ok(!probe.logs.includes('E2E_PASS=true'));
});
