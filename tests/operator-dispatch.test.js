import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import SEA from 'gun/sea.js';
import { createOperatorDispatchHandler, REMOTE_QUEUE_SCRIPT } from '../src/operator-runtime/dispatch.js';
import { createForkRecord, revokeFork } from '../src/agents/fork-contract.js';
import { queueOperatorTask, watchOperatorTask, operatorTaskReceipt } from '../operator/delegate-task.js';

const require = createRequire(import.meta.url);
const { runOnce: runPrivateWorkerOnce } = require('../scripts/ops/operator-private-worker.cjs');
const workerQueue = require('../apps/agent/thomas-agent/node/agent-task-queue.js');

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
    db.prepare('UPDATE tasks SET status=? WHERE id=?').run('running',record.id);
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


// Separate processes are essential: an in-process Gun read may return the
// writer's memory cache rather than data actually held by the isolated relay.
const relayProgram = "\nconst http = require('node:http');\nconst gunFactory = require('gun');\nconst server = http.createServer();\ngunFactory({ web: server, peers: [], file: process.argv[1], axe: false, multicast: false, stats: false });\nserver.listen(0, '127.0.0.1', () => console.log('TEST_RELAY_PORT=' + server.address().port));\n";
const crmProgram = "\nconst assert = require('node:assert/strict');\nconst gunFactory = require('gun');\nconst { openLedger, createProspect, transitionProspect, pendingProjections } = require('./apps/agent/thomas-agent/node/revenue-ledger');\nconst { projectPendingCrm } = require('./apps/agent/thomas-agent/node/revenue-crm-projection');\nconst { buildLeadId } = require('./apps/agent/thomas-agent/node/crm-sync');\nconst { port, mode, dir, taskId, eventId } = JSON.parse(process.argv[1]);\nassert.ok(Number.isInteger(port) && port > 0 && port < 65536);\nconst gun = gunFactory({ peers: ['http://127.0.0.1:' + port + '/gun'], axe: false, multicast: false, rad: false, radisk: false, localStorage: false, stats: false });\nconst crmRoot = gun.get('isolated-test-crm');\nconst touchRoot = gun.get('isolated-test-touches');\nconst input = { name: 'Synthetic CRM prospect', contact: taskId + '@example.test', sourceUrl: 'https://example.test' };\nconst recordId = buildLeadId({ name: input.name, contact: input.contact, link: input.sourceUrl });\nasync function main() {\n  if (mode === 'write') {\n    const db = openLedger({ filePath: require('node:path').join(dir, 'isolated-revenue.sqlite') });\n    try {\n      const first = createProspect(db, input);\n      assert.equal(first.created, true);\n      const change = transitionProspect(db, { prospectId: first.prospect.id, toState: 'verified', idempotencyKey: taskId, payload: { synthetic: true } });\n      const replay = createProspect(db, input);\n      assert.equal(replay.created, false);\n      assert.equal(replay.prospect.id, first.prospect.id);\n      const sameEvent = transitionProspect(db, { prospectId: first.prospect.id, toState: 'verified', idempotencyKey: taskId });\n      assert.equal(sameEvent.replayed, true);\n      assert.equal(sameEvent.event.id, change.event.id);\n      const receipt = await projectPendingCrm(db, { writeOptions: { crmRoot, touchRoot, timeoutMs: 8000 } });\n      assert.deepEqual(receipt, { attempted: 1, succeeded: 1, failed: 0, errors: [] });\n      assert.equal(pendingProjections(db).length, 0);\n      assert.equal((await projectPendingCrm(db, { writeOptions: { crmRoot, touchRoot } })).attempted, 0);\n      for (const table of ['prospects','revenue_events','projection_outbox']) assert.equal(db.prepare('SELECT count(*) n FROM ' + table).get().n, 1);\n      const deliveryAttempts = db.prepare('SELECT count(*) n FROM delivery_attempts').get().n;\n      assert.equal(deliveryAttempts, 0);\n      return { eventId: change.event.id, recordId, deliveryAttempts };\n    } finally { db.close(); }\n  }\n  assert.equal(mode, 'read');\n  // No ledger is opened in this process; it can only read over loopback.\n  const read = (node, predicate) => new Promise((resolve, reject) => {\n    const timer = setTimeout(() => reject(new Error('independent relay read timed out')), 8000);\n    node.on((value, key, msg, event) => {\n      if (!value || !predicate(value)) return;\n      clearTimeout(timer);\n      event?.off?.();\n      resolve(value);\n    });\n  });\n  const [record, touch] = await Promise.all([\n    read(crmRoot.get(recordId), value => value.canonicalEventId === eventId && value.canonicalState === 'verified' && !!value.nextBestAction),\n    read(touchRoot.get('revenue-event-' + eventId), value => value.recordId === recordId && value.type === 'note' && !!value.summary)\n  ]);\n  assert.equal(record.id, recordId);\n  assert.equal(record.email, input.contact);\n  assert.equal(record.status, 'Lead');\n  assert.equal(record.nextBestAction, 'Follow the canonical revenue state machine.');\n  assert.equal(touch.id, 'revenue-event-' + eventId);\n  assert.equal(touch.summary, 'prospect -> verified');\n  return { eventId, recordId, status: record.status, nextBestAction: record.nextBestAction };\n}\nmain().then(value => { console.log('TEST_CRM_RESULT=' + JSON.stringify(value)); setTimeout(() => process.exit(0), 100); },\n  error => { console.error(error); process.exit(1); });\n";
function isolatedEnv(dir) {
  // Never pass production relay credentials or agent configuration to Gun.
  return { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, NODE_ENV: 'test' };
}
async function startIsolatedRelay(dir) {
  const child = spawn(process.execPath, ['-e', relayProgram, join(dir, 'relay-data')], {
    env: isolatedEnv(dir), stdio: ['ignore', 'pipe', 'pipe']
  });
  try {
    const port = await new Promise((resolve, reject) => {
      let output = '';
      let errors = '';
      const timer = setTimeout(() => reject(new Error('isolated relay startup timeout: ' + errors)), 10000);
      child.stderr.on('data', chunk => { errors += chunk; });
      child.stdout.on('data', chunk => {
        output += chunk;
        const match = output.match(/TEST_RELAY_PORT=(\d+)\n/);
        if (match) { clearTimeout(timer); resolve(Number(match[1])); }
      });
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', code => { clearTimeout(timer); reject(new Error('relay exited: ' + code + ' ' + errors)); });
    });
    return { child, port };
  } catch (error) { child.kill(); throw error; }
}
function runIsolatedCrm(dir, port, mode, taskId, eventId) {
  const result = spawnSync(process.execPath, ['-e', crmProgram, JSON.stringify({ dir, port, mode, taskId, eventId })], {
    env: isolatedEnv(dir), encoding: 'utf8', timeout: 25000
  });
  assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
  const line = result.stdout.split('\n').find(value => value.startsWith('TEST_CRM_RESULT='));
  assert.ok(line, 'CRM subprocess must emit a receipt');
  return JSON.parse(line.slice('TEST_CRM_RESULT='.length));
}

test('signed Operator request runs real private worker and independently reads synthetic CRM projection from loopback relay', async t => {
  // Model inference is stubbed; the queue, worker, revenue ledger, projection writer
  // and loopback Gun read are real. Nothing targets production.
  const enqueue = { action: 'enqueue', requestId: 'diagnostic-request-123', title: 'Synthetic CRM', text: 'Record one fictional example.test prospect in the isolated test ledger. Do not send anything.' };
  const dir = await mkdtemp(join(tmpdir(), 'operator-signed-sqlite-'));
  let relay;
  const dbPath = join(dir, 'isolated-queue.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE tasks(owner_alias TEXT NOT NULL,id TEXT NOT NULL,status TEXT NOT NULL,updated_at TEXT NOT NULL,record_json TEXT NOT NULL,source TEXT NOT NULL DEFAULT 'sqlite',claim_token TEXT,claim_expires_at INTEGER,PRIMARY KEY(owner_alias,id)) WITHOUT ROWID");
  const script = REMOTE_QUEUE_SCRIPT
    .replace(/if \[ -f .*?fi\n/, '')
    .replace('cd "$HOME/.3dvr/portal/apps/agent"', `cd '${dir}'`)
    .replace('/opt/node-v22/bin/node', process.execPath);
  let transportCalls = 0;
  const run = async input => {
    transportCalls++;
    const execution = spawnSync('bash', ['-s', '--', Buffer.from(JSON.stringify(input)).toString('base64url')], {
      input: script, encoding: 'utf8', timeout: 15000,
      env: {
        ...process.env,
        THREEDVR_AGENT_QUEUE_STORE: 'sqlite',
        THREEDVR_AGENT_OWNER_ALIAS: '3dvr-managed',
        THREEDVR_AGENT_WORKER_CAPABILITIES: 'codex,node',
        THREEDVR_AGENT_QUEUE_DB: dbPath,
      },
    });
    assert.equal(execution.status, 0, execution.stderr || 'local managed queue transport failed');
    return JSON.parse(execution.stdout);
  };
  const handler = createOperatorDispatchHandler({ config, run });
  try {
    const noProof = await request(handler, enqueue, pair, { authProof: '' });
    assert.equal(noProof.statusCode, 401);
    const stranger = await request(handler, enqueue, await SEA.pair());
    assert.equal(stranger.statusCode, 403);
    assert.equal(transportCalls, 0, 'unauthorized requests cannot touch SQLite');

    const accepted = await request(handler, enqueue);
    assert.equal(accepted.statusCode, 202);
    const id = accepted.data.record.id;
    assert.match(id, /^operator-http-[0-9a-f]{24}-diagnostic-request-123$/);
    const row = db.prepare('SELECT * FROM tasks WHERE id=?').get(id);
    assert.equal(row.status, 'queued');
    assert.equal(row.source, 'operator-http');
    assert.equal(row.owner_alias, '3dvr-managed');
    assert.equal(JSON.parse(row.record_json).unsafe, false);

    // A status poll is a read, even while the private worker holds a write lock.
    db.exec('PRAGMA journal_mode=WAL; BEGIN IMMEDIATE');
    try {
      db.prepare("UPDATE tasks SET status='running' WHERE id=?").run(id);
      const status = await request(handler, { action: 'status', requestId: enqueue.requestId });
      assert.equal(status.statusCode, 200);
      assert.equal(status.data.record.id, id);
      assert.equal(status.data.record.status, 'queued', 'only committed state is visible');
    } finally { db.exec('ROLLBACK'); }

    const replay = await request(handler, enqueue);
    assert.equal(replay.statusCode, 202);
    assert.equal(replay.data.record.id, id);
    assert.equal(db.prepare('SELECT count(*) AS n FROM tasks').get().n, 1,
      'same signed request must not enqueue a duplicate');
    assert.equal(transportCalls, 3, 'one enqueue, one status and one idempotent retry');

    // Invoke the real private-worker selection, SQLite claim, and result-writing
    // code with only the model executor stubbed. No hosted inference or SSH.
    relay = await startIsolatedRelay(dir);
    let syntheticExecutions = 0;
    let receipt;
    const workerOptions = {
      queueDb: dbPath, ownerAlias: '3dvr-managed', gunSync: false,
      deviceId: 'ci-isolated-private-worker', workerCapabilities: 'codex,node',
      workerRiskClasses: 'draft,low',
    };
    const isolatedWorkerQueue = {
      listTasks: options => workerQueue.listTasks({ ...options, ...workerOptions }),
      canWorkerRunTask: (record, options) =>
        workerQueue.canWorkerRunTask(record, { ...options, ...workerOptions }),
      runQueuedTask: (record, options) => workerQueue.runQueuedTask(record, {
        ...options, ...workerOptions,
        runAgentTaskImpl: async () => {
          syntheticExecutions++;
          receipt = runIsolatedCrm(dir, relay.port, 'write', id);
          return { ok: true, result: { stdout: 'Synthetic CRM event ' + receipt.eventId } };
        },
      }),
    };
    // The authoritative source is the SQLite column, not a caller-controlled
    // queueSource property embedded in record_json.
    db.prepare('UPDATE tasks SET source=?,record_json=? WHERE id=?').run(
      'sqlite', JSON.stringify({...JSON.parse(row.record_json),queueSource:'operator-http'}), id);
    assert.equal(await runPrivateWorkerOnce(isolatedWorkerQueue), 0);
    assert.equal(syntheticExecutions, 0);
    db.prepare('UPDATE tasks SET source=?,record_json=? WHERE id=?').run('operator-http',row.record_json,id);
    assert.equal(await runPrivateWorkerOnce(isolatedWorkerQueue), 1,
      'private worker must select and claim the signed task');
    assert.equal(syntheticExecutions, 1);
    const completed = await request(handler, { action: 'status', requestId: enqueue.requestId });
    assert.equal(completed.statusCode, 200);
    assert.equal(completed.data.record.status, 'completed');
    assert.equal(completed.data.record.workerDeviceId, 'ci-isolated-private-worker');
    assert.ok(receipt?.eventId);
    assert.equal(completed.data.record.resultSummary, 'Synthetic CRM event ' + receipt.eventId);
    assert.equal(completed.data.record.resultText, 'Synthetic CRM event ' + receipt.eventId);
    assert.ok(Number.isFinite(Date.parse(completed.data.record.startedAt)));
    const persisted = JSON.parse(db.prepare('SELECT record_json FROM tasks WHERE id=?').get(id).record_json);
    assert.ok(Number.isFinite(Date.parse(persisted.completedAt)));
    assert.ok(Date.parse(persisted.completedAt) >= Date.parse(completed.data.record.startedAt));
    const readback = runIsolatedCrm(dir, relay.port, 'read', id, receipt.eventId);
    assert.equal(readback.recordId, receipt.recordId);
    assert.equal(readback.eventId, receipt.eventId);
    assert.equal(await runPrivateWorkerOnce(isolatedWorkerQueue), 0,
      'completed task is not replayed');
    assert.equal(syntheticExecutions, 1, 'model executor is invoked only once');
    const queueRecords = db.prepare('SELECT count(*) AS n FROM tasks').get().n;
    assert.equal(queueRecords, 1);
    assert.equal(receipt.deliveryAttempts, 0);
    // Only fixture-generated identifiers and results; never log auth proofs or credentials.
    t.diagnostic('ISOLATED_OPERATOR_RECEIPT=' + JSON.stringify({
      taskId: id, workerDeviceId: completed.data.record.workerDeviceId,
      startedAt: completed.data.record.startedAt, completedAt: persisted.completedAt,
      status: completed.data.record.status, eventId: readback.eventId,
      crmRecordId: readback.recordId, crmStatus: readback.status,
      nextBestAction: readback.nextBestAction, queueRecords, syntheticExecutions,
      deliveryAttempts: receipt.deliveryAttempts, executor: 'synthetic',
    }));

    // Separate fresh fixture: change the authoritative origin after a
    // previously valid selection, before atomic claim. No model or CRM call.
    const raceRequest = {...enqueue,requestId:'diagnostic-request-race'};
    const race = await request(handler,raceRequest);
    assert.equal(race.statusCode,202);
    const raceId = race.data.record.id;
    const selected = (await isolatedWorkerQueue.listTasks({queueStore:'sqlite'})).find(task=>task.id===raceId);
    assert.equal(selected.queueSource,'operator-http');
    db.prepare('UPDATE tasks SET source=? WHERE id=?').run('sqlite',raceId);
    const rejected = await isolatedWorkerQueue.runQueuedTask(selected,{queueStore:'sqlite',gunSync:false});
    assert.equal(rejected.ok,false);
    assert.match(rejected.error,/Invalid signed Operator task after claim/);
    assert.equal(db.prepare('SELECT status FROM tasks WHERE id=?').get(raceId).status,'failed');
    assert.equal(syntheticExecutions,1,'changed source must never invoke the synthetic executor');
    t.diagnostic('ISOLATED_ORIGIN_GUARD=wrong source rejected at selection and after claim');

  } finally {
    if (relay?.child && relay.child.exitCode === null && relay.child.signalCode === null) {
      const stopped = new Promise(resolve => relay.child.once('exit', resolve));
      relay.child.kill('SIGKILL');
      await stopped;
    }
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});


test('signed Operator request runs real private worker without counting a lost claim as execution', async () => {
  const task = {
    id: 'operator-http-0123456789abcdef01234567-test-request-123',
    status: 'queued', backend: 'codex', queueSource: 'operator-http', unsafe: false,
  };
  for (const [result, expected] of [
    [{ ok: false, skipped: true, reason: 'claimed by another worker' }, 0],
    [{ ok: true }, 1],
    [{ ok: false, error: 'synthetic terminal failure' }, 1],
  ]) {
    let calls = 0;
    const count = await runPrivateWorkerOnce({
      listTasks: async () => [task],
      canWorkerRunTask: () => ({ ok: true }),
      runQueuedTask: async () => { calls++; return result; },
    }, {});
    assert.equal(count, expected);
    assert.equal(calls, 1, 'must not retry a lost claim');
  }
});

test('signed Operator request runs real private worker only for pinned recovery diagnostic', async () => {
  const normal = {id:'operator-http-0123456789abcdef01234567-test-request-123',
    status:'queued',backend:'codex',queueSource:'operator-http',unsafe:false};
  const health = {...normal,id:'operator-http-health-0123456789abcdef01234567-test-request-123',
    backend:'health',task:'operator-health-v1',tenantAlias:'operator-owner',
    approvalStatus:'not_required',requiredCapabilities:'',maxRuntimeMs:1000};
  const other = {...health,id:health.id.replace('123','456')};
  const mode = {THREEDVR_OPERATOR_HEALTH_ONLY:'1',THREEDVR_OPERATOR_HEALTH_ENABLED:'1',
    THREEDVR_OPERATOR_HEALTH_TASK_ID:health.id};
  for (const [config,rows,expected] of [
    [mode,[normal,other,health],health.id],
    [mode,[normal,other],null],
    [{...mode,THREEDVR_OPERATOR_HEALTH_TASK_ID:''},[normal,health],null],
    [{...mode,THREEDVR_OPERATOR_HEALTH_TASK_ID:normal.id},[normal,health],null],
    [{...mode,THREEDVR_OPERATOR_HEALTH_ENABLED:'0'},[normal,health],null],
    [mode,[normal,{...health,backend:'codex'}],null],
    [mode,[normal,{...health,status:'completed'}],null],
    [{},[normal,health],normal.id],
  ]) {
    const selected = [];
    let scans = 0;
    const reads = [];
    const count = await runPrivateWorkerOnce({
      listTasks:async()=>{scans++;return rows;},
      readTask:async id=>{reads.push(id);return rows.find(row=>row.id===id) || null;},
      canWorkerRunTask:()=>({ok:true}),
      runQueuedTask:async task=>{selected.push(task.id);return {ok:true};},
    },config);
    assert.deepEqual(selected,expected?[expected]:[]);
    assert.equal(count,expected?1:0);
    const pinned = config.THREEDVR_OPERATOR_HEALTH_ONLY === '1';
    const validPin = pinned && config.THREEDVR_OPERATOR_HEALTH_ENABLED === '1'
      && config.THREEDVR_OPERATOR_HEALTH_TASK_ID === health.id;
    assert.equal(scans,pinned?0:1,'recovery mode must never scan the backlog');
    assert.deepEqual(reads,validPin?[health.id]:[],'only a valid pin may trigger a point lookup');
  }
});

test('signed Operator request runs real private worker health diagnostic without model execution', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'operator-health-'));
  const dbPath = join(dir, 'queue.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE tasks(owner_alias TEXT NOT NULL,id TEXT NOT NULL,status TEXT NOT NULL,updated_at TEXT NOT NULL,record_json TEXT NOT NULL,source TEXT NOT NULL DEFAULT 'sqlite',claim_token TEXT,claim_expires_at INTEGER,PRIMARY KEY(owner_alias,id)) WITHOUT ROWID");
  const script = REMOTE_QUEUE_SCRIPT
    .replace(/if \[ -f .*?fi\n/, '')
    .replace('cd "$HOME/.3dvr/portal/apps/agent"', `cd '${dir}'`)
    .replace('/opt/node-v22/bin/node', process.execPath);
  const admin = await SEA.pair();
  const enabled = {...config, THREEDVR_OPERATOR_HEALTH_ENABLED:'1',
    THREEDVR_OPERATOR_ADMIN_BINDINGS:JSON.stringify({'agent@3dvr':admin.pub})};
  let calls = 0;
  const run = async input => {
    calls++;
    const out = spawnSync('bash',['-s','--',Buffer.from(JSON.stringify(input)).toString('base64url')],{
      input:script,encoding:'utf8',timeout:15000,env:{...isolatedEnv(dir),
        THREEDVR_AGENT_QUEUE_STORE:'sqlite',THREEDVR_AGENT_OWNER_ALIAS:'3dvr-managed',
        THREEDVR_AGENT_WORKER_CAPABILITIES:'node',THREEDVR_AGENT_QUEUE_DB:dbPath}
    });
    assert.equal(out.status,0,out.stderr);
    return JSON.parse(out.stdout);
  };
  const health = {action:'health-enqueue',requestId:'diagnostic-request-123'};
  const status = {...health,action:'health-status'};
  const handler = createOperatorDispatchHandler({config:enabled,run});
  const disabled = createOperatorDispatchHandler({config,run});
  try {
    assert.equal((await request(disabled,health)).statusCode,403);
    assert.equal((await request(handler,health,admin)).statusCode,403);
    assert.equal((await request(handler,status,admin)).statusCode,403);
    assert.equal((await request(handler,health,pair,{authProof:''})).statusCode,401);
    assert.equal((await request(handler,health,pair,{action:'health-status'})).statusCode,403);
    assert.equal((await request(handler,{...health,text:'arbitrary model prompt'})).statusCode,400);
    assert.equal(calls,0);
    const accepted = await request(handler,health);
    assert.equal(accepted.statusCode,202);
    const id = accepted.data.record.id;
    assert.match(id,/^operator-http-health-[0-9a-f]{24}-diagnostic-request-123$/);
    assert.equal((await request(handler,health)).data.record.id,id);
    const normal = createOperatorDispatchHandler({config:enabled,run:async input=>({ok:true,record:input.record})});
    assert.notEqual((await request(normal,enqueue)).data.record.id,id);
    assert.equal(db.prepare('SELECT count(*) n FROM tasks').get().n,1);
    const row = db.prepare('SELECT record_json FROM tasks WHERE id=?').get(id);
    const record = JSON.parse(row.record_json);
    const opts = {queueDb:dbPath,ownerAlias:'3dvr-managed',gunSync:false,
      deviceId:'ci-isolated-health-worker',workerCapabilities:'node',workerRiskClasses:'draft'};
    let modelCalls = 0;
    let lifeEvents = 0;
    const queue = {
      listTasks: options=>workerQueue.listTasks({...options,...opts}),
      readTask: (id,options)=>workerQueue.readTask(id,{...options,...opts}),
      canWorkerRunTask:(record,options)=>workerQueue.canWorkerRunTask(record,{...options,...opts}),
      runQueuedTask:(record,options)=>workerQueue.runQueuedTask(record,{...options,...opts,
        runAgentTaskImpl:async()=>{modelCalls++;throw Error('Unexpected model call');},
        recordLifeEventImpl:async()=>{lifeEvents++;throw Error('Unexpected life event');}})
    };
    assert.equal(await runPrivateWorkerOnce(queue,{}),0);
    db.prepare('UPDATE tasks SET source=? WHERE id=?').run('sqlite',id);
    assert.equal(await runPrivateWorkerOnce(queue,enabled),0);
    db.prepare('UPDATE tasks SET source=?,record_json=? WHERE id=?').run('operator-http',JSON.stringify({...record,backend:'codex'}),id);
    assert.equal(await runPrivateWorkerOnce(queue,enabled),0);
    // Even if a stale selection races a changed row, the claim path must not invoke a model.
    await queue.runQueuedTask({...record,queueSource:'operator-http'},{queueStore:'sqlite'});
    assert.equal(modelCalls,0);
    assert.equal(db.prepare('SELECT status FROM tasks WHERE id=?').get(id).status,'failed');
    // Use a fresh signed request rather than replaying a terminal diagnostic.
    const second = {...health,requestId:'diagnostic-request-456'};
    const fresh = await request(handler,second);
    assert.equal(fresh.statusCode,202);
    assert.equal(await runPrivateWorkerOnce(queue,{...enabled,THREEDVR_OPERATOR_HEALTH_ONLY:'1',
      THREEDVR_OPERATOR_HEALTH_TASK_ID:fresh.data.record.id}),1);
    const done = await request(handler,{...second,action:'health-status'});
    assert.equal(done.statusCode,200);
    assert.equal(done.data.record.status,'completed');
    assert.equal(done.data.record.workerDeviceId,'ci-isolated-health-worker');
    assert.match(done.data.record.resultText,/3dvr-worker-ok/);
    assert.equal(await runPrivateWorkerOnce(queue,enabled),0);
    assert.equal((await request(handler,{...second,action:'health-enqueue'})).data.record.status,'completed');
    assert.equal(modelCalls,0);
    assert.equal(lifeEvents,0);
    assert.equal(db.prepare('SELECT count(*) n FROM tasks').get().n,2);
    t.diagnostic('ISOLATED_HEALTH_RECEIPT='+JSON.stringify({id:done.data.record.id,status:done.data.record.status,worker:done.data.record.workerDeviceId,modelCalls,lifeEvents}));
  } finally {db.close();await rm(dir,{recursive:true,force:true});}
});
