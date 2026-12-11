#!/usr/bin/env node
// Cross-process Gun read-back verifier.
//
// Spawned by gun-db.js verifyOnWire() as a SEPARATE Node process so the
// read-back travels over the wire to the relay and back. A read-back inside
// the writer's own process is not verification: in-process Gun instances
// share one local graph and will happily confirm writes that never left
// the machine (the phantom-write failure this file exists to prevent).
//
// Usage:
//   node gun-verify-read.js '<json>'
//   json: {
//     "relay": "wss://portal.3dvr.tech/gun-relay",
//     "timeoutMs": 15000,
//     "checks": [
//       { "path": ["3dvr-crm", "<record-id>"], "field": "updatedAt", "equals": "<iso>" },
//       { "path": ["3dvr-portal", "agentOps", "<owner>", "runtime"] }
//     ]
//   }
//
// A check passes when the node at `path` is readable from the relay and,
// when `field` is given, that field is present (and equal to `equals`
// when provided). A check with `"absent": true` passes instead when the
// node reads back as gone (undefined, or metadata-only / all-null fields
// after a tombstone). `"waitMs"` in the config delays the read by that
// many milliseconds before connecting: gun-db's delayed post-exit
// verification launches this verifier detached with a wait so the read
// happens after the writer process has fully exited (see gun-db.js).
// Prints exactly one JSON line on stdout:
//   { "ok": bool, "results": [{ "path": [...], "found": bool, "match": bool }] }
// Exit codes: 0 = every check passed, 4 = some check failed,
//             3 = no peer connection, 2 = bad usage.

const Gun = require('gun');

function fail(code, message) {
  console.error(`gun-verify-read: ${message}`);
  process.exit(code);
}

let config;
try {
  config = JSON.parse(process.argv[2] || '');
} catch {
  fail(2, 'first argument must be a JSON config');
}
if (!config || !config.relay || !Array.isArray(config.checks) || !config.checks.length) {
  fail(2, 'config requires relay and a non-empty checks array');
}

const timeoutMs = Number(config.timeoutMs) > 0 ? Number(config.timeoutMs) : 15000;
const waitMs = Number(config.waitMs) > 0 ? Number(config.waitMs) : 0;
const peers = [config.relay];
if (config.relay.startsWith('wss://')) peers.push(`https://${config.relay.slice('wss://'.length)}`);
if (config.relay.startsWith('ws://')) peers.push(`http://${config.relay.slice('ws://'.length)}`);

const gunOptions = { peers, rad: false, radisk: false, localStorage: false };
try {
  gunOptions.WebSocket = require('ws');
} catch {
  // Fall back to Gun's bundled Node transport.
}
const gun = Gun(gunOptions);

const hardTimer = setTimeout(() => {
  console.log(JSON.stringify({ ok: false, results: [], error: 'hard timeout' }));
  process.exit(4);
}, waitMs + timeoutMs + 15000);

function peerConnected() {
  // Only the configured relay's own wire counts. Gun's multicast discovery
  // can surface stray local peers; a read-back through one of those says
  // nothing about the relay.
  try {
    const peersMap = gun.back('opt.peers') || {};
    const peer = peersMap[config.relay]
      || Object.values(peersMap).find((entry) => entry && entry.id === config.relay);
    return Boolean(peer && peer.wire && peer.wire.readyState === 1);
  } catch {
    return false;
  }
}

function dialPeers() {
  // Gun dials lazily; without a nudge the wire never opens and the
  // readyState watch below would time out on a healthy relay.
  try {
    const mesh = gun.back('opt.mesh');
    const peersMap = gun.back('opt.peers') || {};
    if (mesh && typeof mesh.hi === 'function') {
      Object.values(peersMap).forEach((peer) => {
        try { mesh.hi(peer); } catch { /* keep polling regardless */ }
      });
    }
  } catch {
    // Fall through to polling.
  }
}

function waitForPeer(ms) {
  if (peerConnected()) return Promise.resolve(true);
  dialPeers();
  return new Promise((resolve) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (peerConnected()) {
        clearInterval(timer);
        resolve(true);
      } else if (Date.now() - started >= ms) {
        clearInterval(timer);
        resolve(false);
      }
    }, 100);
  });
}

function readOnce(pathSegments, ms) {
  return new Promise((resolve) => {
    let node = gun;
    for (const segment of pathSegments) node = node.get(segment);
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(undefined);
    }, ms);
    node.once((data) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(data);
    });
  });
}

function nodeIsAbsent(data) {
  if (data === undefined || data === null) return true;
  if (typeof data !== 'object') return false;
  // A tombstoned node reads back as metadata only, or with every field
  // null. Either counts as absent.
  return Object.keys(data).every(
    (key) => key === '_' || data[key] === null || data[key] === undefined
  );
}

function evaluate(check, data) {
  if (check.absent) {
    const absent = nodeIsAbsent(data);
    return { path: check.path, found: !absent, match: absent, absent: true };
  }
  let found = data !== undefined && data !== null;
  let value;
  if (found && check.field) {
    value = typeof data === 'object' ? data[check.field] : undefined;
    found = value !== undefined && value !== null;
  } else if (found && !check.field) {
    value = typeof data === 'object' ? data._ : data;
  }
  let match = found;
  if (match && check.equals !== undefined) {
    match = String(value) === String(check.equals);
  }
  return { path: check.path, found, match };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Gun sync is eventually consistent and a single .once can answer from a
// partial local graph before the relay's response lands, so poll the read
// until the check matches or the per-check budget runs out.
async function readCheck(check, budgetMs) {
  const started = Date.now();
  let result;
  // Always perform at least one real read: evaluating "no data yet" would
  // trivially satisfy an absent check without touching the relay.
  do {
    const data = await readOnce(check.path, 1500);
    result = evaluate(check, data);
    if (!result.match) await sleep(600);
  } while (!result.match && Date.now() - started < budgetMs);
  return result;
}

(async () => {
  // Delayed post-exit verification: the caller (gun-db verifyDelayed)
  // launches this process detached and exits; the wait guarantees the
  // writer is fully gone before the read, so the answer can only come
  // from the relay and other peers, never the writer's own graph.
  if (waitMs > 0) await sleep(waitMs);
  const connected = await waitForPeer(timeoutMs);
  if (!connected) {
    clearTimeout(hardTimer);
    console.log(JSON.stringify({ ok: false, results: [], error: `no peer connected at ${config.relay}` }));
    process.exit(3);
  }

  const results = [];
  for (const check of config.checks) {
    results.push(await readCheck(check, Math.min(timeoutMs, 10000)));
  }

  clearTimeout(hardTimer);
  const ok = results.every((result) => result.match);
  console.log(JSON.stringify({ ok, results }));
  process.exit(ok ? 0 : 4);
})().catch((error) => {
  clearTimeout(hardTimer);
  console.log(JSON.stringify({ ok: false, results: [], error: String(error && error.message || error) }));
  process.exit(4);
});
