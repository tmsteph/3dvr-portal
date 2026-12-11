const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');
const Gun = require('gun');
const { installSafeGunJsonParser } = require('./gun-json-compat');

installSafeGunJsonParser();
// Default peer is the live OVH portal relay. The retired Fly relay
// (gun-relay-3dvr.fly.dev) is a divergent, effectively empty graph: the
// 2026-12-11 Gun writer audit found this library defaulting to it, so its
// whole writer family wrote client data to the wrong graph while reporting
// success from local put acks. THREEDVR_GUN_RELAY still overrides.
const RELAY = process.env.THREEDVR_GUN_RELAY || 'wss://portal.3dvr.tech/gun-relay';
const PEER_TIMEOUT_MS = Number.parseInt(process.env.THREEDVR_GUN_PEER_TIMEOUT_MS || '15000', 10);
// Durability standard (2026-12-11 relay diagnosis, ops/gun-writer-audit-
// 2026-12-11.md): a write-time cross-process read-back can be answered by
// the writer's own graph via mesh GET fan-out while the writer is still
// connected, so it does NOT prove the relay kept the node. A write counts
// as durable only when a fresh process reads it back at least this long
// after the writer process has fully exited. verifyDelayed() enforces
// this floor; there is no way to schedule a shorter "delayed" check.
const DELAYED_VERIFY_MIN_WAIT_MS = 60000;
const APP_ROOT = process.env.THREEDVR_GUN_ROOT || '3dvr';
const CRM_ROOT = process.env.THREEDVR_GUN_CRM || 'crm';
const LEADS_ROOT = process.env.THREEDVR_GUN_LEADS || 'leads';
const OUTREACH_ARTIFACTS_ROOT = process.env.THREEDVR_GUN_OUTREACH_ARTIFACTS || 'outreach-artifacts';
const OPS_ROOT = process.env.THREEDVR_GUN_OPS || 'ops';
const AUTOPILOT_ROOT = process.env.THREEDVR_GUN_AUTOPILOT || 'autopilot';
const PORTAL_ROOT = process.env.THREEDVR_GUN_PORTAL_ROOT || '3dvr-portal';

let WebSocketImpl = null;
try {
  // Pass the ws package explicitly, per the repaired Pakk watcher standard:
  // a Node Gun client without an explicit WebSocket implementation can
  // silently never connect, and a local put ack then masquerades as delivery.
  WebSocketImpl = require('ws');
} catch {
  WebSocketImpl = null;
}

const gunOptions = { peers: [RELAY] };
if (WebSocketImpl) gunOptions.WebSocket = WebSocketImpl;
const gun = Gun(gunOptions);

function slugify(input) {
  return String(input || '')
    .toLowerCase()
    .trim()
    .replace(/['"]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function leadsNode() {
  return gun.get(APP_ROOT).get(CRM_ROOT).get(LEADS_ROOT);
}

function outreachArtifactsNode() {
  return gun.get(APP_ROOT).get(CRM_ROOT).get(OUTREACH_ARTIFACTS_ROOT);
}

function autopilotRunsNode() {
  return gun.get(APP_ROOT).get(OPS_ROOT).get(AUTOPILOT_ROOT).get('runs');
}

function autopilotStateNode() {
  return gun.get(APP_ROOT).get(OPS_ROOT).get(AUTOPILOT_ROOT).get('state');
}

function websiteUpgradeFulfillmentNode() {
  return gun.get(APP_ROOT).get(OPS_ROOT).get(AUTOPILOT_ROOT).get('website-upgrade-fulfillment');
}

function portalAgentOpsNode() {
  return gun.get(PORTAL_ROOT).get('agentOps');
}

function portalCrmNode() {
  return gun.get('3dvr-crm');
}

function portalCrmTouchLogNode() {
  return gun.get(PORTAL_ROOT).get('crm-touch-log');
}

// Node paths as arrays, for cross-process verification checks.
function crmRecordPath(id) {
  return ['3dvr-crm', id];
}

function crmTouchPath(id) {
  return [PORTAL_ROOT, 'crm-touch-log', id];
}

function leadPath(id) {
  return [APP_ROOT, CRM_ROOT, LEADS_ROOT, id];
}

function outreachArtifactPath(id) {
  return [APP_ROOT, CRM_ROOT, OUTREACH_ARTIFACTS_ROOT, id];
}

function autopilotStatePath() {
  return [APP_ROOT, OPS_ROOT, AUTOPILOT_ROOT, 'state'];
}

function websiteUpgradeFulfillmentPath(sessionId) {
  return [APP_ROOT, OPS_ROOT, AUTOPILOT_ROOT, 'website-upgrade-fulfillment', sessionId];
}

function portalAgentOpsPath(...keys) {
  return [PORTAL_ROOT, 'agentOps', ...keys];
}

// --- Peer gate + cross-process verification (the watcher standard) ---
//
// A Gun put ack fires from the writer's own graph; it says nothing about
// peer delivery. Writers in this family must therefore:
//   1. waitForPeer() before writing, and fail loudly if no peer connects;
//   2. verifyOnWire() after writing: a SEPARATE Node process reads the
//      record back over the wire from the relay. A read-back inside this
//      process is not verification (in-process instances share one graph);
//   3. treat durability as unproven until a DELAYED post-exit read-back
//      confirms it: verifyDelayed() launches the verifier detached with
//      a >=60s wait, so the read happens after this writer process has
//      fully exited. A write-time read can be served by the writer's own
//      graph through mesh GET fan-out and has repeatedly masked relay
//      drops (2026-12-11 diagnosis, root cause 2). "Verified" means
//      on-the-wire at write time; "durable" means the delayed read
//      found it. Anything that matters gets the delayed read.

function runVerifierOnce(relay, checks, timeoutMs) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({ relay, timeoutMs: Math.min(timeoutMs, 15000), checks });
    execFile(
      process.execPath,
      [path.join(__dirname, 'gun-verify-read.js'), payload],
      { timeout: timeoutMs + 20000, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout) => {
        const line = String(stdout || '').trim().split('\n').filter(Boolean).pop();
        if (!line) {
          reject(new Error(`gun-db: cross-process verification produced no result${error ? `: ${error.message}` : ''}`));
          return;
        }
        try {
          resolve(JSON.parse(line));
        } catch {
          reject(new Error('gun-db: cross-process verification returned unparseable output'));
        }
      }
    );
  });
}

async function verifyWithRelay(relay, checks, timeoutMs = 20000) {
  const first = await runVerifierOnce(relay, checks, timeoutMs);
  if (first.ok) return first;
  // Relay propagation can lag a fresh write slightly; one retry before
  // declaring the write unverified.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  return runVerifierOnce(relay, checks, timeoutMs);
}

// Launch gun-verify-read.js as a DETACHED child that waits `waitMs`
// (floored at DELAYED_VERIFY_MIN_WAIT_MS) and only then performs the
// read-back. The child is unref'd and its stdout is appended to
// `resultFile` (one JSON verdict line per scheduled check), so the
// writer can exit fully — which is the entire point: a read made after
// the writer process is gone can only be answered by the relay or other
// peers, never by the writer's own graph. Returns immediately with
// { scheduled, waitMs, resultFile }; the verdict lands in resultFile
// after the wait plus the read.
function runVerifierDelayed(relay, checks, options = {}) {
  const waitMs = Math.max(
    DELAYED_VERIFY_MIN_WAIT_MS,
    Number(options.waitMs) > 0 ? Number(options.waitMs) : 0
  );
  const timeoutMs = options.timeoutMs || 20000;
  const resultFile = options.resultFile
    || path.join(__dirname, 'gun-delayed-verify-results.log');
  const payload = JSON.stringify({
    relay,
    timeoutMs: Math.min(timeoutMs, 15000),
    waitMs,
    checks,
  });
  const fd = fs.openSync(resultFile, 'a');
  try {
    const child = spawn(
      process.execPath,
      [path.join(__dirname, 'gun-verify-read.js'), payload],
      { detached: true, stdio: ['ignore', fd, fd] }
    );
    child.unref();
  } finally {
    fs.closeSync(fd);
  }
  return { scheduled: true, waitMs, resultFile };
}

function verifyDelayed(checks, options = {}) {
  return runVerifierDelayed(RELAY, checks, options);
}

function createPeerTools(gunInstance, relay = RELAY) {
  let hiFromRelay = false;
  try {
    gunInstance.on('hi', (peer) => {
      if (peer && peer.id === relay) hiFromRelay = true;
    });
  } catch {
    // Older Gun builds: fall through to wire polling in peerConnected().
  }

  // Connection only counts when it is to the configured relay itself.
  // Any-peer checks are fooled by Gun's multicast discovery, which can
  // surface a stray local graph peer whose "hi" and read-backs say nothing
  // about the relay (exactly what a dead-relay test run did before this
  // was scoped: writes "verified" against the wrong graph).
  function peerConnected() {
    if (hiFromRelay) return true;
    try {
      const peers = gunInstance.back('opt.peers') || {};
      const peer = peers[relay] || Object.values(peers).find((entry) => entry && entry.id === relay);
      return Boolean(peer && peer.wire && peer.wire.readyState === 1);
    } catch {
      return false;
    }
  }

  // Gun dials its peers lazily: a wire is only opened once the mesh is
  // nudged (a graph read/write, or mesh.hi directly). A gate that merely
  // watches readyState before any graph activity would wait forever, so
  // waitForPeer dials first, then watches.
  function dialPeers() {
    try {
      const mesh = gunInstance.back('opt.mesh');
      const peers = gunInstance.back('opt.peers') || {};
      if (mesh && typeof mesh.hi === 'function') {
        Object.values(peers).forEach((peer) => {
          try { mesh.hi(peer); } catch { /* keep polling regardless */ }
        });
      }
    } catch {
      // Fall through: polling still applies, and a later graph op dials.
    }
  }

  function waitForPeer(timeoutMs = PEER_TIMEOUT_MS) {
    if (peerConnected()) return Promise.resolve(true);
    dialPeers();
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const timer = setInterval(() => {
        if (peerConnected()) {
          clearInterval(timer);
          resolve(true);
        } else if (Date.now() - started >= timeoutMs) {
          clearInterval(timer);
          reject(new Error(
            `gun-db: no Gun peer connected at ${relay} within ${timeoutMs}ms. `
            + 'Refusing to write: a local put ack is not delivery, and writing '
            + 'unconnected would be a phantom write (see ops/gun-writer-audit-2026-12-11.md).'
          ));
        }
      }, 100);
    });
  }

  function verifyOnWire(checks, timeoutMs) {
    return verifyWithRelay(relay, checks, timeoutMs);
  }

  return { peerConnected, waitForPeer, verifyOnWire };
}

const defaultTools = createPeerTools(gun, RELAY);
const peerConnected = defaultTools.peerConnected;
const waitForPeer = defaultTools.waitForPeer;

function verifyOnWire(checks, timeoutMs) {
  return verifyWithRelay(RELAY, checks, timeoutMs);
}

function putNode(node, payload, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('gun-db: put timed out waiting for an ack'));
    }, timeoutMs);
    node.put(payload, (ack) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (ack && ack.err) reject(new Error(`gun-db: put failed: ${ack.err}`));
      else resolve(ack || {});
    });
  });
}

function chainForPath(pathSegments) {
  let node = gun;
  for (const segment of pathSegments) node = node.get(segment);
  return node;
}

function loadNodeOnce(pathSegments, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(undefined);
    }, timeoutMs);
    chainForPath(pathSegments).once((data) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(data);
    });
  });
}

async function loadNode(pathSegments, timeoutMs = 10000) {
  // Poll until the node shows up or the budget runs out: a cold client's
  // first .once can answer undefined from its own empty graph before the
  // relay's response lands (observed live against the stuck canary
  // record: first read undefined, every later read returned all fields).
  // A single-shot load would conclude "absent" for a node that exists —
  // fatal for load-then-null, which would then delete nothing and call
  // it verified.
  const started = Date.now();
  let data = await loadNodeOnce(pathSegments, Math.min(2000, timeoutMs));
  while ((data === undefined || data === null) && Date.now() - started < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 600));
    data = await loadNodeOnce(pathSegments, 2000);
  }
  return data;
}

// Gate, put, then verify the write from a separate process. Throws on any
// failure; resolves with the verification result for the checked node.
async function putAndVerify(node, payload, check, options = {}) {
  const timeoutMs = options.timeoutMs || 10000;
  await waitForPeer(options.peerTimeoutMs);
  await putNode(node, payload, timeoutMs);
  const outcome = await verifyOnWire([check], options.verifyTimeoutMs);
  if (!outcome.ok) {
    throw new Error(
      `gun-db: write to ${check.path.join('/')} was not verified on the relay `
      + 'by a separate process; treating it as not delivered.'
    );
  }
  return outcome.results[0];
}

// putAndVerify, plus the durability step: schedule the delayed post-exit
// read-back of the same check and return immediately so the caller can
// exit. Resolves { verified, delayed }; the write counts as durable only
// when the delayed verdict (one JSON line appended to delayed.resultFile)
// reports ok.
async function putAndVerifyDelayed(node, payload, check, options = {}) {
  const verified = await putAndVerify(node, payload, check, options);
  const delayed = verifyDelayed([check], options);
  return { verified, delayed };
}

// Load-then-null delete (2026-12-11 diagnosis, fix 2): Gun only
// tombstones fields the deleting client has loaded into its own graph,
// so a put(null) from a client that never read the node deletes nothing
// — that is how the stuck canary record survived 11+ delete rounds.
// This loads the full node first, puts explicit nulls for every scalar
// field, then a node-level null, then verifies absence from a separate
// process. Resolves { found, nulledFields, verified }; found:false (and
// no write) when the node was already absent. Durability of the
// tombstone still requires the delayed post-exit read: verifyDelayed
// with an { absent: true } check on the same path.
async function deleteAndVerify(pathSegments, options = {}) {
  const timeoutMs = options.timeoutMs || 10000;
  await waitForPeer(options.peerTimeoutMs);
  const data = await loadNode(pathSegments, timeoutMs);
  if (data === undefined || data === null) {
    return { found: false, nulledFields: [], verified: true };
  }
  const fields = Object.keys(data).filter((key) => key !== '_'
    && (data[key] === null || ['string', 'number', 'boolean'].includes(typeof data[key])));
  const node = chainForPath(pathSegments);
  if (fields.length) {
    const nullified = {};
    for (const field of fields) nullified[field] = null;
    await putNode(node, nullified, timeoutMs);
  }
  // Node-level null as well; its ack semantics vary by Gun build, so a
  // failure here is not fatal — the absent verification below decides.
  await putNode(node, null, timeoutMs).catch(() => {});
  const outcome = await verifyOnWire([{ path: pathSegments, absent: true }], options.verifyTimeoutMs);
  if (!outcome.ok) {
    throw new Error(
      `gun-db: delete of ${pathSegments.join('/')} was not verified absent `
      + 'on the relay by a separate process.'
    );
  }
  return { found: true, nulledFields: fields, verified: true };
}

module.exports = {
  gun,
  RELAY,
  PEER_TIMEOUT_MS,
  APP_ROOT,
  CRM_ROOT,
  LEADS_ROOT,
  OUTREACH_ARTIFACTS_ROOT,
  OPS_ROOT,
  AUTOPILOT_ROOT,
  PORTAL_ROOT,
  leadsNode,
  outreachArtifactsNode,
  autopilotRunsNode,
  autopilotStateNode,
  websiteUpgradeFulfillmentNode,
  portalAgentOpsNode,
  portalCrmNode,
  portalCrmTouchLogNode,
  slugify,
  crmRecordPath,
  crmTouchPath,
  leadPath,
  outreachArtifactPath,
  autopilotStatePath,
  websiteUpgradeFulfillmentPath,
  portalAgentOpsPath,
  createPeerTools,
  verifyWithRelay,
  peerConnected,
  waitForPeer,
  verifyOnWire,
  putAndVerify,
  DELAYED_VERIFY_MIN_WAIT_MS,
  runVerifierDelayed,
  verifyDelayed,
  putAndVerifyDelayed,
  deleteAndVerify,
};
