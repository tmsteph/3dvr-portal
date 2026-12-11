const path = require('path');
const { execFile } = require('child_process');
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
//      process is not verification (in-process instances share one graph).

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

// Gate, put, then verify the write from a separate process. Throws on any
// failure; resolves with the verification result for the checked node.
async function putAndVerify(node, payload, check, options = {}) {
  const timeoutMs = options.timeoutMs || 10000;
  await waitForPeer(options.peerTimeoutMs);
  await new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('gun-db: write timed out waiting for a put ack'));
    }, timeoutMs);
    node.put(payload, (ack) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (ack && ack.err) reject(new Error(`gun-db: write failed: ${ack.err}`));
      else resolve(ack || {});
    });
  });
  const outcome = await verifyOnWire([check], options.verifyTimeoutMs);
  if (!outcome.ok) {
    throw new Error(
      `gun-db: write to ${check.path.join('/')} was not verified on the relay `
      + 'by a separate process; treating it as not delivered.'
    );
  }
  return outcome.results[0];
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
};
