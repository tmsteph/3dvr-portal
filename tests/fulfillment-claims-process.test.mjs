import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openFulfillmentClaims } from '../src/money/fulfillment-claims.mjs';

const moduleUrl = new URL('../src/money/fulfillment-claims.mjs', import.meta.url).href;
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fulfillment-process-'));
  const path = join(dir, 'claims.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return path;
}
function worker(t, path, session, mode) {
  const program = `
    import { openFulfillmentClaims } from ${JSON.stringify(moduleUrl)};
    const [path, session, mode] = process.argv.slice(1);
    process.send('ready');
    process.once('message', () => {
      const db = openFulfillmentClaims(path);
      const result = db.claim(session);
      if (mode === 'record') db.record(session, result.token, 42);
      process.send(result);
      if (mode === 'clean') { db.close(); process.disconnect(); }
    });`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', program, path, session, mode], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc']
  });
  const exited = once(child, 'exit');
  const ready = once(child, 'message');
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await exited; });
  return { child, exited, ready };
}
async function start(w) {
  const [ready] = await w.ready;
  assert.equal(ready, 'ready');
  const reply = once(w.child, 'message');
  w.child.send('go');
  return (await reply)[0];
}

test('eight independent processes racing on a new DB acquire exactly one checkout', { timeout: 20000 }, async t => {
  const path = fixture(t);
  const workers = Array.from({ length: 8 }, () => worker(t, path, 'cs_test_process_race', 'clean'));
  await Promise.all(workers.map(w => w.ready));
  const results = await Promise.all(workers.map(start));
  assert.equal(results.filter(r => r.status === 'acquired').length, 1);
  assert.equal(results.filter(r => r.status === 'reconcile-required').length, 7);
  for (const w of workers) assert.deepEqual(await w.exited, [0, null]);
});
for (const mode of ['pending', 'record']) {
  test(`forced process death preserves ${mode} state on reopen`, { timeout: 20000 }, async t => {
    const path = fixture(t), session = 'cs_test_process_crash';
    const w = worker(t, path, session, mode);
    assert.equal((await start(w)).status, 'acquired');
    assert.equal(w.child.kill('SIGKILL'), true);
    assert.deepEqual(await w.exited, [null, 'SIGKILL']);
    const db = openFulfillmentClaims(path);
    try {
      assert.deepEqual(db.claim(session), mode === 'record'
        ? { status: 'recorded', issueNumber: 42 }
        : { status: 'reconcile-required' });
    } finally { db.close(); }
  });
}
