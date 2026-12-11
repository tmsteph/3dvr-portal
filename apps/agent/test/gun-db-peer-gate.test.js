const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

// Requiring gun-db starts a live Gun client, so these checks run in child
// processes that exit explicitly instead of keeping the test runner alive.
const gunDbModule = path.join(__dirname, '..', 'thomas-agent', 'node', 'gun-db.js');

function runChild(script) {
  const env = { ...process.env };
  delete env.THREEDVR_GUN_RELAY;
  const out = execFileSync(process.execPath, ['-e', script], { env, timeout: 20000, encoding: 'utf8' });
  // Requiring gun-db starts a real Gun client, which prints its hello
  // banner to stdout; the child's own verdict is always the last line.
  return out.trim().split('\n').pop();
}

test('gun-db defaults to the live portal relay, not the retired Fly relay', () => {
  const out = runChild(`
    const db = require(${JSON.stringify(gunDbModule)});
    console.log(db.RELAY);
    process.exit(0);
  `);
  assert.equal(out, 'wss://portal.3dvr.tech/gun-relay');
});

test('peer gate resolves when a peer wire is open', () => {
  const out = runChild(`
    const db = require(${JSON.stringify(gunDbModule)});
    const stub = {
      on() {},
      back() { return { 'wss://example.invalid/gun': { wire: { readyState: 1 } } }; },
    };
    db.createPeerTools(stub, 'wss://example.invalid/gun').waitForPeer(1000)
      .then(() => { console.log('resolved'); process.exit(0); })
      .catch((error) => { console.log('rejected: ' + error.message); process.exit(0); });
  `);
  assert.equal(out, 'resolved');
});

test('delayed verification enforces the 60s post-exit floor', () => {
  const out = runChild(`
    const db = require(${JSON.stringify(gunDbModule)});
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const file = path.join(os.tmpdir(), 'gun-delayed-verify-test-' + process.pid + '.log');
    const scheduled = db.verifyDelayed(
      [{ path: ['3dvr-crm', 'diag-canary-test'], field: 'canaryToken', equals: 'x' }],
      { waitMs: 1000, resultFile: file }
    );
    console.log(JSON.stringify({ waitMs: scheduled.waitMs, min: db.DELAYED_VERIFY_MIN_WAIT_MS, file: scheduled.resultFile === file }));
    process.exit(0);
  `);
  const parsed = JSON.parse(out);
  assert.equal(parsed.min, 60000);
  assert.equal(parsed.waitMs, 60000);
  assert.equal(parsed.file, true);
});

test('gun-delete-node rejects bad usage without touching the relay', () => {
  const { spawnSync } = require('node:child_process');
  const deleteCli = path.join(__dirname, '..', 'thomas-agent', 'node', 'gun-delete-node.js');
  const result = spawnSync(process.execPath, [deleteCli, '{}'], { encoding: 'utf8', timeout: 15000 });
  assert.equal(result.status, 2);
});

test('peer gate rejects loudly when no peer connects', () => {
  const out = runChild(`
    const db = require(${JSON.stringify(gunDbModule)});
    const stub = {
      on() {},
      back() { return {}; },
    };
    db.createPeerTools(stub, 'wss://example.invalid/gun').waitForPeer(300)
      .then(() => { console.log('resolved'); process.exit(0); })
      .catch((error) => { console.log('rejected: ' + error.message); process.exit(0); });
  `);
  assert.match(out, /rejected: gun-db: no Gun peer connected/);
});
