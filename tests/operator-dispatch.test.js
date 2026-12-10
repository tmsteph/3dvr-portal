import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
import SEA from 'gun/sea.js';
import { createOperatorDispatchHandler, REMOTE_QUEUE_SCRIPT } from '../src/operator-runtime/dispatch.js';
import { createForkRecord, revokeFork } from '../src/agents/fork-contract.js';
import { queueOperatorTask, watchOperatorTask, operatorTaskReceipt } from '../operator/delegate-task.js';

const origin = 'https://operator.3dvr.tech';
const pair = await SEA.pair();
const config = {THREEDVR_OPERATOR_OWNER_BINDINGS:JSON.stringify({'tmsteph@3dvr':pair.pub})};
async function request(handler, data, signer = pair, extra = {}) {
  const body = {...data,authPub:signer.pub,authProof:await SEA.sign({...data,scope:'operator-runtime-task',pub:signer.pub,origin,iat:Date.now()},signer),...extra};
  const res = {setHeader(){},end(raw){this.data=JSON.parse(raw);}};
  await handler({method:'POST',headers:{origin},body},res);
  return res;
}
const enqueue = {action:'enqueue',requestId:'diagnostic-request-123',text:'Calculate 6 times 7. Make no changes.',title:'Arithmetic'};

test('real signed requests enqueue only bounded Codex tasks and isolate status by signer', async () => {
  const inputs = [];
  const handler = createOperatorDispatchHandler({config,run:async input => {inputs.push(input);return {ok:true,record:{id:input.id,status:'queued'}};}});
  assert.equal((await request(handler,enqueue)).statusCode,202);
  assert.equal(inputs[0].record.backend,'codex');
  assert.equal(inputs[0].record.requiredCapabilities,'codex');
  assert.equal(inputs[0].record.unsafe,false);
  assert.equal(inputs[0].record.approvalStatus,'not_required');
  assert.equal(inputs[0].record.maxRuntimeMs,120000);
  assert.equal((await request(handler,{action:'status',requestId:enqueue.requestId})).statusCode,200);
  assert.equal(inputs[0].id,inputs[1].id);
  assert.equal((await request(handler,enqueue,await SEA.pair())).statusCode,403);
  assert.equal(inputs.length,2);
});

test('unsigned, tampered, expired and wrong-origin requests never reach the queue', async () => {
  let calls = 0;
  const handler = createOperatorDispatchHandler({config,run:async () => {calls++;return {ok:true};}});
  assert.equal((await request(handler,enqueue,pair,{text:'Different task'})).statusCode,403);
  assert.equal((await request(handler,enqueue,pair,{authProof:''})).statusCode,401);
  const old = await SEA.sign({...enqueue,scope:'operator-runtime-task',pub:pair.pub,origin,iat:Date.now()-600000},pair);
  assert.equal((await request(handler,enqueue,pair,{authProof:old})).statusCode,401);
  const res={setHeader(){},end(){}};
  await handler({method:'POST',headers:{origin:'https://evil.example'},body:enqueue},res);
  assert.equal(res.statusCode,403);
  assert.equal(calls,0);
});

test('an interrupted queue transport reports uncertain delivery and never retries', async () => {
  let calls = 0;
  const handler = createOperatorDispatchHandler({config,run:async () => {calls++;throw Error('broken connection');}});
  const result=await request(handler,enqueue);
  assert.equal(result.statusCode,503);
  assert.match(result.data.error,/not confirmed/);
  assert.equal(calls,1);
});

test('actual SQLite transport is idempotent and preserves historical and running tasks', async () => {
  const dir=await mkdtemp(join(tmpdir(),'operator-dispatch-test-'));
  const dbPath=join(dir,'queue.sqlite');
  const db=new DatabaseSync(dbPath);
  db.exec('CREATE TABLE tasks(owner_alias TEXT,id TEXT,status TEXT,updated_at TEXT,record_json TEXT,source TEXT,PRIMARY KEY(owner_alias,id))');
  const insert=db.prepare('INSERT INTO tasks VALUES(?,?,?,?,?,?)');
  const historical={id:'old-task',task:'historical do not replay',unsafe:true};
  insert.run('3dvr-managed',historical.id,'queued','old',JSON.stringify(historical),'sqlite');
  const script=REMOTE_QUEUE_SCRIPT.replace(/if \[ -f .*?fi\n/,'').replace('cd "$HOME/.3dvr/portal/apps/agent"',`cd '${dir}'`).replace('/opt/node-v22/bin/node',process.execPath);
  const record={id:'operator-http-test-task-123',task:'synthetic only',status:'queued',updatedAt:new Date().toISOString()};
  const invoke=input => spawnSync('bash',['-s','--',Buffer.from(JSON.stringify(input)).toString('base64url')],{input:script,encoding:'utf8',env:{...process.env,THREEDVR_AGENT_QUEUE_STORE:'sqlite',THREEDVR_AGENT_OWNER_ALIAS:'3dvr-managed',THREEDVR_AGENT_WORKER_CAPABILITIES:'codex,node',THREEDVR_AGENT_QUEUE_DB:dbPath}});
  try {
    const input={action:'enqueue',id:record.id,prefix:'operator-http-test-',record};
    assert.equal(invoke(input).status,0);
    // A worker with a reserved writer lock must not prevent signed status polling.
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('UPDATE tasks SET status=? WHERE id=?').run('running',record.id);
      const duringWrite=invoke({action:'status',id:record.id,prefix:input.prefix});
      assert.equal(duringWrite.status,0,duringWrite.stderr);
      assert.equal(JSON.parse(duringWrite.stdout).record.status,'queued');
    } finally {db.exec('COMMIT');}
    const afterWrite=invoke({action:'status',id:record.id,prefix:input.prefix});
    assert.equal(afterWrite.status,0,afterWrite.stderr);
    assert.equal(JSON.parse(afterWrite.stdout).record.status,'running');
    const retry=invoke(input);
    assert.equal(retry.status,0,retry.stderr);
    assert.equal(JSON.parse(retry.stdout).record.status,'running');
    assert.equal(db.prepare('SELECT count(*) n FROM tasks').get().n,2);
    assert.equal(db.prepare('SELECT record_json FROM tasks WHERE id=?').get('old-task').record_json,JSON.stringify(historical));
    assert.notEqual(invoke({...input,record:{...record,task:'conflicting'}}).status,0);
    const fullText = 'complete output '.repeat(500);
    db.prepare('UPDATE tasks SET status=?,record_json=? WHERE id=?').run('completed', JSON.stringify({
      ...record, resultSummary: fullText.slice(0,2000), resultText: fullText,
      resultSummaryTruncated: true, resultTruncated: false
    }), record.id);
    const saved = JSON.parse(invoke({action:'status',id:record.id,prefix:input.prefix}).stdout).record;
    assert.equal(saved.resultText, fullText);
    assert.equal(saved.resultSummaryTruncated, true);
    assert.equal(saved.resultTruncated, false);
    assert.match(operatorTaskReceipt(saved), /complete output/);
    assert.ok(operatorTaskReceipt(saved).endsWith(fullText.trim()));
    const missing=invoke({action:'status',id:'missing',prefix:input.prefix});
    assert.equal(JSON.parse(missing.stdout).missing,true);
  } finally {db.close();await rm(dir,{recursive:true,force:true});}
});

test('browser recovers a lost enqueue response by looking up the same signed task', async () => {
  const previous = Object.fromEntries(['Gun','localStorage','location','fetch'].map(key => [key,globalThis[key]]));
  const user={is:{pub:pair.pub,alias:'tmsteph@3dvr'},_:{sea:pair},recall(){}};
  const Gun=() => ({user:() => user});
  Gun.SEA=SEA;
  globalThis.Gun=Gun;
  globalThis.localStorage={getItem:key=>({signedIn:'true',alias:'tmsteph@3dvr',userPubKey:pair.pub}[key] || null)};
  globalThis.location={origin};
  const inputs=[];
  const handler=createOperatorDispatchHandler({config,run:async input=>{
    inputs.push(input);
    return {ok:true,record:{id:input.id,status:input.action === 'enqueue' ? 'queued' : 'completed',resultSummary:'42'}};
  }});
  globalThis.fetch=async (url,options)=>{
    assert.equal(url,'/api/operator-task');
    const body=JSON.parse(options.body);
    const res={setHeader(){},end(raw){this.data=JSON.parse(raw);}};
    await handler({method:'POST',headers:{origin},body},res);
    if(body.action === 'enqueue') throw Error('response lost after durable write');
    return {ok:res.statusCode<300,status:res.statusCode,json:async()=>res.data};
  };
  try {
    const task=await queueOperatorTask({text:enqueue.text,title:enqueue.title});
    assert.equal(task.confirmed,false);
    const done=await new Promise(resolve=>watchOperatorTask(task.taskId,{onUpdate:resolve}));
    assert.equal(done.status,'completed');
    assert.equal(done.resultSummary,'42');
    assert.deepEqual(inputs.map(input=>input.action),['enqueue','status']);
    assert.equal(inputs[0].id,inputs[1].id);
  } finally {for(const [key,value] of Object.entries(previous)){if(value===undefined)delete globalThis[key];else globalThis[key]=value;}}
});

test('task receipts prefer complete output and explicitly label the storage bound', () => {
  const text = 'a'.repeat(6000) + 'TAIL';
  const receipt = operatorTaskReceipt({status:'completed',resultText:text,resultSummary:text.slice(0,2000),resultSummaryTruncated:true});
  assert.ok(receipt.endsWith('TAIL'));
  assert.ok(receipt.includes(text));
  assert.match(operatorTaskReceipt({status:'completed',resultText:'partial',resultTruncated:true}), /storage limit/);
  assert.match(operatorTaskReceipt({status:'completed',resultSummary:'legacy result'}), /legacy result/);
});

test('a bound admin identity enqueues as itself and a stranger is still refused', async () => {
  const adminPair = await SEA.pair();
  const cfg = {
    THREEDVR_OPERATOR_OWNER_BINDINGS: JSON.stringify({'tmsteph@3dvr': pair.pub}),
    THREEDVR_OPERATOR_ADMIN_BINDINGS: JSON.stringify({'claude@3dvr': adminPair.pub}),
  };
  const inputs = [];
  const handler = createOperatorDispatchHandler({config: cfg, run: async input => {inputs.push(input); return {ok:true, record:{id:input.id, status:'queued'}};}});
  // Owner flow is unchanged: the tenant stamp stays operator-owner.
  assert.equal((await request(handler, enqueue)).statusCode, 202);
  assert.equal(inputs[0].record.tenantAlias, 'operator-owner');
  // The admin enqueues under its own principal, never the owner's.
  assert.equal((await request(handler, enqueue, adminPair)).statusCode, 202);
  assert.equal(inputs[1].record.tenantAlias, 'claude@3dvr');
  assert.notEqual(inputs[1].id, inputs[0].id);
  // Status stays scoped to the signer: the admin reads back its own task id.
  assert.equal((await request(handler, {action:'status', requestId:enqueue.requestId}, adminPair)).statusCode, 200);
  assert.equal(inputs[2].id, inputs[1].id);
  // An unbound identity is still refused before anything reaches the queue.
  assert.equal((await request(handler, enqueue, await SEA.pair())).statusCode, 403);
  assert.equal(inputs.length, 3);
});

test('a forked admin keeps dispatch access only while its fork is active and grants admin', async () => {
  const adminPair = await SEA.pair();
  const forkFor = (permissions, options = {}) => createForkRecord({
    parentAlias: 'tmsteph@3dvr',
    parentPub: pair.pub,
    parentPermissions: [
      'suggest', 'edit', 'github_write', 'admin',
      'workspace.read', 'workspace.write', 'workspace.export',
      'workspace.manage_access', 'workspace.sync',
    ],
    childAlias: 'claude@3dvr',
    childPub: adminPair.pub,
    permissions,
    note: 'Dispatch fork gate test',
  }, { now: 1000, idFactory: () => 'fork_dispatch_test', ...options });
  const handlerFor = (forks) => {
    const inputs = [];
    const handler = createOperatorDispatchHandler({
      config: {
        THREEDVR_OPERATOR_OWNER_BINDINGS: JSON.stringify({'tmsteph@3dvr': pair.pub}),
        THREEDVR_OPERATOR_ADMIN_BINDINGS: JSON.stringify({'claude@3dvr': adminPair.pub}),
        THREEDVR_FORKS: JSON.stringify(forks),
      },
      run: async input => { inputs.push(input); return {ok:true, record:{id:input.id, status:'queued'}}; },
    });
    return { handler, inputs };
  };

  // Active fork granting admin: enqueue works, stamped with the fork alias.
  const active = handlerFor([forkFor(['suggest', 'admin'])]);
  assert.equal((await request(active.handler, enqueue, adminPair)).statusCode, 202);
  assert.equal(active.inputs[0].record.tenantAlias, 'claude@3dvr');
  assert.equal((await request(active.handler, {action:'status', requestId:enqueue.requestId}, adminPair)).statusCode, 200);

  // Downgraded fork (admin removed): the binding alone no longer suffices.
  const downgraded = handlerFor([forkFor(['suggest'])]);
  assert.equal((await request(downgraded.handler, enqueue, adminPair)).statusCode, 403);
  assert.equal(downgraded.inputs.length, 0);

  // Revoked fork: access ends at once, still without touching the queue.
  const revoked = handlerFor([revokeFork(forkFor(['suggest', 'admin']), 2000)]);
  assert.equal((await request(revoked.handler, enqueue, adminPair)).statusCode, 403);
  assert.equal(revoked.inputs.length, 0);

  // The owner is not a fork child and is unaffected by fork records.
  assert.equal((await request(revoked.handler, enqueue)).statusCode, 202);
});

test('signed dispatch reaches the real private SQLite worker, then a draft-only CRM fixture persists exactly once', { timeout: 90000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'operator-signed-worker-'));
  const dbPath = join(dir, 'queue.sqlite');
  const require = createRequire(import.meta.url);
  const queue = require('../apps/agent/thomas-agent/node/agent-task-queue.js');
  const { runOnce } = require('../scripts/ops/operator-private-worker.cjs');
  const options = { queueDb: dbPath, ownerAlias: '3dvr-managed', workerCapabilities: 'codex,node',
    workerRiskClasses: 'read_only,draft,workspace_write', deviceId: 'synthetic-test-worker' };
  const script = REMOTE_QUEUE_SCRIPT.replace(/if \[ -f .*?fi\n/, '')
    .replace('cd "$HOME/.3dvr/portal/apps/agent"', 'cd "$TEST_QUEUE_DIR"')
    .replace('/opt/node-v22/bin/node', '"$TEST_NODE"');
  let executions = 0;
  const text = 'Synthetic prospect draft only; no outreach or external changes.';
  const prospectId = 'synthetic-qualified-prospect';
  const candidate = { name: 'Synthetic signed worker prospect', contact: 'signed-worker@example.test',
    sourceUrl: 'https://example.test/signed-worker', campaignId: 'market-research',
    subject: 'Synthetic draft', body: 'Synthetic only; never deliver.', attemptId: 'synthetic-draft-1' };
  const fingerprint = createHash('sha256').update(JSON.stringify(candidate)).digest('hex');
  const receipt = JSON.stringify({ kind: 'operator_draft_prepared', prospectId, fingerprint, approvalRequired: true });
  const handler = createOperatorDispatchHandler({ config, run: async input => {
    const child = spawnSync('bash', ['-s', '--', Buffer.from(JSON.stringify(input)).toString('base64url')], {
      input: script, encoding: 'utf8', env: { ...process.env, TEST_QUEUE_DIR: dir, TEST_NODE: process.execPath,
        THREEDVR_AGENT_QUEUE_STORE: 'sqlite', THREEDVR_AGENT_OWNER_ALIAS: '3dvr-managed',
        THREEDVR_AGENT_WORKER_CAPABILITIES: 'codex,node', THREEDVR_AGENT_QUEUE_DB: dbPath }
    });
    assert.equal(child.status, 0, child.stderr);
    return JSON.parse(child.stdout);
  } });
  const worker = {
    listTasks: opts => queue.listTasks({ ...opts, ...options }),
    canWorkerRunTask: (record, opts) => queue.canWorkerRunTask(record, { ...opts, ...options }),
    runQueuedTask: (record, opts) => queue.runQueuedTask(record, { ...opts, ...options,
      runAgentTaskImpl: async args => {
        executions++;
        assert.ok(args.at(-1).startsWith(`Operator delegated task: ${text}\n`));
        assert.match(args.at(-1), /Do not send messages, spend money/);
        return { ok: true, backend: 'codex', result: { stdout: receipt } };
      }
    })
  };
  try {
    assert.deepEqual(worker.listTasks({ queueStore: 'sqlite', gunSync: false }), []);
    const data = { action: 'enqueue', requestId: 'synthetic-signed-worker-123', text, title: 'Synthetic draft' };
    const queued = await request(handler, data);
    assert.equal(queued.statusCode, 202);
    assert.equal(queued.data.record.status, 'queued');
    assert.equal(await runOnce(worker), 1);
    const status = await request(handler, { action: 'status', requestId: data.requestId });
    assert.equal(status.statusCode, 200);
    assert.equal(status.data.record.id, queued.data.record.id);
    assert.equal(status.data.record.status, 'completed');
    assert.equal(status.data.record.resultText, receipt);
    assert.equal(status.data.record.workerDeviceId, 'synthetic-test-worker');
    const times = ['createdAt', 'startedAt', 'updatedAt'].map(key => Date.parse(status.data.record[key]));
    assert.ok(times.every(Number.isFinite), 'signed status must retain actual execution timestamps');
    assert.ok(times[0] <= times[1] && times[1] <= times[2]);
    const retry = await request(handler, data);
    assert.equal(retry.data.record.status, 'completed');
    assert.equal(await runOnce(worker), 0);
    assert.equal(executions, 1);
    const db = new DatabaseSync(dbPath);
    try {
      const rows = db.prepare('SELECT status,record_json,claim_token FROM tasks WHERE owner_alias=?').all('3dvr-managed');
      assert.equal(rows.length, 1);
      assert.equal(rows[0].status, 'completed');
      assert.equal(JSON.parse(rows[0].record_json).resultText, receipt);
      assert.equal(JSON.parse(rows[0].record_json).startedAt, status.data.record.startedAt);
      assert.equal(rows[0].claim_token, null);
    } finally { db.close(); }

    // Exercise the draft-only ledger bridge using signed status readback.
    // Qualification is seeded independently; the worker may not approve or send.
    const { createProspect, openLedger, transitionProspect, pendingProjections } =
      require('../apps/agent/thomas-agent/node/revenue-ledger.js');
    const { projectPendingCrm } = require('../apps/agent/thomas-agent/node/revenue-crm-projection.js');
    const { recordOperatorDraft } = require('../apps/agent/thomas-agent/node/revenue-worker.js');
    const ledger = openLedger({ filePath: join(dir, 'revenue.sqlite') });
    const taskId = status.data.record.id;
    const childCode = ` 
const [mode, file, gunPath, writerPath, raw] = process.argv.slice(1);
const input = JSON.parse(raw);
const gun = require(gunPath)({ peers: [], file, radisk: true, rad: true,
  axe: false, multicast: false, localStorage: false, stats: false });
const crmRoot = gun.get('fixture-crm'), touchRoot = gun.get('fixture-touches');
const read = (root, id) => new Promise(resolve => root.get(id).once(value => resolve(value ?? null)));
(async () => {
  const value = mode === 'write'
    ? await require(writerPath).writeCrmSync(input, { crmRoot, touchRoot, timeoutMs: 5000 })
    : { record: await read(crmRoot, input.recordId), touches: await Promise.all(input.touchIds.map(id => read(touchRoot, id))) };
  process.stdout.write('FIXTURE_RESULT=' + JSON.stringify(value) + '\\n', () => process.exit(0));
})().catch(error => { console.error(error); process.exit(1); });
`;
    const gunChild = (mode, input) => {
      const child = spawnSync(process.execPath, ['-e', childCode, mode, join(dir, 'crm-disk'),
        require.resolve('gun'), require.resolve('../apps/agent/thomas-agent/node/crm-sync.js'), JSON.stringify(input)], {
        cwd: dir, encoding: 'utf8', timeout: 15000,
        env: { PATH: process.env.PATH || '', HOME: dir, TMPDIR: dir, NODE_ENV: 'test' }
      });
      assert.ifError(child.error);
      assert.equal(child.status, 0, child.stderr + '\n' + child.stdout);
      const line = child.stdout.split(/\r?\n/).find(value => value.startsWith('FIXTURE_RESULT='));
      assert.ok(line, child.stdout);
      return JSON.parse(line.slice('FIXTURE_RESULT='.length));
    };
    try {
      const { prospect } = createProspect(ledger, { ...candidate, id: prospectId });
      const readTask = async id => {
        const response = await request(handler, { action: 'status', requestId: data.requestId });
        assert.equal(response.statusCode, 200);
        assert.equal(response.data.record.id, id);
        return response.data.record;
      };
      const input = { prospectId: prospect.id, taskId, candidate };
      await assert.rejects(recordOperatorDraft(ledger, input, { readTask }), /qualified prospect/);
      const verified = transitionProspect(ledger, { prospectId: prospect.id, toState: 'verified',
        idempotencyKey: taskId + ':verified', payload: { sourceUrl: candidate.sourceUrl } });
      await assert.rejects(recordOperatorDraft(ledger, input), /Trusted Operator task readback/);
      await assert.rejects(recordOperatorDraft(ledger, input, {
        readTask: async () => ({ ...status.data.record, status: 'queued' })
      }), /Completed attributable/);
      await assert.rejects(recordOperatorDraft(ledger, { ...input, candidate: { ...candidate, body: 'changed' } }, { readTask }), /exact draft/);
      assert.equal(ledger.prepare('SELECT COUNT(*) AS total FROM revenue_events').get().total, 1);
      const drafted = await recordOperatorDraft(ledger, input, { readTask });
      const result = await projectPendingCrm(ledger, { write: async payload => gunChild('write', payload) });
      assert.equal(result.succeeded, 2, JSON.stringify(result));
      assert.equal(pendingProjections(ledger).length, 0);
      const recordId = 'agent-lead-signed-worker-example-test';
      const touchIds = [verified.event.id, drafted.event.id].map(id => 'revenue-event-' + id);
      const readback = gunChild('read', { recordId, touchIds });
      assert.equal(readback.record?.id, recordId);
      assert.equal(readback.record.canonicalState, 'drafted');
      assert.equal(readback.record.status, 'Lead');
      assert.equal(Object.hasOwn(readback.record, 'lastPaymentAmountCents'), false);
      for (const [i, touch] of readback.touches.entries()) {
        assert.equal(touch?.id, touchIds[i]);
        assert.equal(touch.recordId, recordId);
        assert.equal(touch.canonicalEventId, [verified.event.id, drafted.event.id][i]);
      }
      assert.equal(Object.hasOwn(readback.touches[0], 'reportedOperatorTaskId'), false);
      assert.equal(readback.touches[1].reportedOperatorTaskId, taskId);
      assert.equal(readback.touches[1].approvalRequired, true);
      assert.equal(Object.hasOwn(readback.touches[1], 'approvalVerified'), false);
      assert.equal(JSON.parse(drafted.event.payload_json).taskId, taskId);
      assert.equal(JSON.parse(drafted.event.payload_json).draft.fingerprint, fingerprint);
      assert.equal(JSON.parse(drafted.event.payload_json).workerDeviceId, 'synthetic-test-worker');
      const replay = await recordOperatorDraft(ledger, input, { readTask });
      assert.equal(replay.replayed, true);
      assert.equal(replay.event.id, drafted.event.id);
      assert.equal(ledger.prepare('SELECT COUNT(*) AS total FROM prospects').get().total, 1);
      assert.equal(ledger.prepare('SELECT COUNT(*) AS total FROM revenue_events').get().total, 2);
      assert.equal(ledger.prepare('SELECT COUNT(*) AS total FROM delivery_attempts').get().total, 0);
      assert.equal((await projectPendingCrm(ledger, { write: async () => assert.fail('unexpected replay write') })).attempted, 0);
    } finally { ledger.close(); }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
