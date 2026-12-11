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
