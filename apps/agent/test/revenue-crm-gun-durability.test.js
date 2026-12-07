const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createProspect, openLedger, pendingProjections, transitionProspect } = require('../thomas-agent/node/revenue-ledger');
const { projectPendingCrm } = require('../thomas-agent/node/revenue-crm-projection');

// Real installed Gun, but no peers, web server, portal configuration or shared
// store. Every invocation has a fresh JS process; the only shared state is
// the disposable disk directory. Never substitute production relay roots here.
const child = String.raw`
const [mode, file, gunPath, writerPath, inputJson] = process.argv.slice(1);
const input = JSON.parse(inputJson);
const gunFactory = require(gunPath);
const gun = gunFactory({
  peers: [], file, radisk: true, rad: true, axe: false,
  multicast: false, localStorage: false, stats: false
});
const crmRoot = gun.get('fixture-crm');
const touchRoot = gun.get('fixture-touches');
const finish = value => process.stdout.write('FIXTURE_RESULT=' + JSON.stringify(value) + '\n', () => process.exit(0));
const read = (root, id) => new Promise(resolve => root.get(id).once(value => resolve(value ?? null)));
(async () => {
  if (mode === 'write') {
    const { writeCrmSync } = require(writerPath);
    finish(await writeCrmSync(input, { crmRoot, touchRoot, timeoutMs: 5000 }));
  } else if (mode === 'read') {
    const [record, touch] = await Promise.all([read(crmRoot, input.recordId), read(touchRoot, input.touchId)]);
    finish({ record, touch });
  } else {
    throw new Error('Unknown fixture mode');
  }
})().catch(error => { console.error(error); process.exit(1); });
`;

function runChild(tmp, mode, input) {
  const result = spawnSync(process.execPath, [
    '-e', child, mode, path.join(tmp, 'gun-data'),
    require.resolve('gun'),
    require.resolve('../thomas-agent/node/crm-sync'),
    JSON.stringify(input)
  ], {
    cwd: tmp,
    timeout: 15000,
    encoding: 'utf8',
    env: { PATH: process.env.PATH || '', HOME: tmp, TMPDIR: tmp, NODE_ENV: 'test' }
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr + '\n' + result.stdout);
  const line = result.stdout.split(/\r?\n/).find(value => value.startsWith('FIXTURE_RESULT='));
  assert.ok(line, result.stdout + '\n' + result.stderr);
  return JSON.parse(line.slice('FIXTURE_RESULT='.length));
}

test('locked Gun disk projection survives writer exit and fresh-process readback', { timeout: 50000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-gun-durable-'));
  let db;
  try {
    db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
    const input = { name: 'Synthetic durability fixture', contact: 'mailto:durable@example.test', sourceUrl: 'https://example.test/provenance/durable' };
    const { prospect } = createProspect(db, input);
    const step = { prospectId: prospect.id, toState: 'verified', idempotencyKey: 'synthetic-durable-readback' };
    const { event } = transitionProspect(db, step);
    const result = await projectPendingCrm(db, {
      write: async payload => runChild(tmp, 'write', payload)
    });
    assert.equal(result.succeeded, 1, JSON.stringify(result));
    assert.equal(pendingProjections(db).length, 0);
    const ids = { recordId: 'agent-lead-durable-example-test', touchId: 'revenue-event-' + event.id };
    const { record, touch } = runChild(tmp, 'read', ids);
    assert.equal(record?.id, ids.recordId);
    assert.equal(record.canonicalEventId, event.id);
    assert.equal(record.canonicalState, 'verified');
    assert.equal(record.status, 'Lead');
    assert.equal(Object.hasOwn(record, 'lastPaymentAmountCents'), false);
    assert.equal(touch?.id, ids.touchId);
    assert.equal(touch.recordId, ids.recordId);
    assert.equal(createProspect(db, input).created, false);
    assert.equal(transitionProspect(db, step).replayed, true);
    assert.equal((await projectPendingCrm(db, {
      write: async () => assert.fail('replayed event must not write again')
    })).attempted, 0);
  } finally {
    if (db) db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
