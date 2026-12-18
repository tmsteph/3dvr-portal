const TERMINAL_STATUSES = new Set(['delivered', 'blocked']);
const VALID_STATUSES = new Set(['received', 'processing', 'delivered', 'blocked', 'failed']);

function nowIso(now = () => new Date()) {
  return now().toISOString();
}

function requireSessionId(order) {
  const sessionId = String(order?.sessionId || '').trim();
  if (!sessionId) throw new Error('Website Upgrade fulfillment requires a Stripe Checkout Session ID.');
  return sessionId;
}

function sessionNode(sessionId) {
  // Keep the real Gun client lazy. Unit tests inject a node factory and should
  // not open a persistent relay connection merely by importing this module.
  const { websiteUpgradeFulfillmentNode } = require('./gun-db');
  return websiteUpgradeFulfillmentNode().get(sessionId);
}

function readNode(node, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out reading Website Upgrade fulfillment state from GunJS.')), timeoutMs);
    node.once((data) => {
      clearTimeout(timer);
      if (data === null || data === undefined) {
        resolve(null);
        return;
      }
      if (typeof data !== 'object' || Array.isArray(data)) {
        reject(new Error('Malformed Website Upgrade fulfillment state in GunJS.'));
        return;
      }
      resolve(data);
    });
  });
}

function writeNode(node, value, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out writing Website Upgrade fulfillment state to GunJS.')), timeoutMs);
    node.put(value, (ack) => {
      clearTimeout(timer);
      if (ack && ack.err) reject(new Error(`GunJS fulfillment write failed: ${ack.err}`));
      else resolve(value);
    });
  });
}

// Real-relay writes go through the peer gate and a cross-process read-back
// (2026-12-11 Gun writer audit): a local put ack is not delivery. Injected
// nodes (unit tests) keep the plain writeNode path.
async function writeState(node, value, options = {}) {
  if (options.node) {
    await writeNode(node, value, options.timeoutMs);
    return;
  }
  const gunDb = require('./gun-db');
  await gunDb.waitForPeer(options.peerTimeoutMs);
  await writeNode(node, value, options.timeoutMs);
  const outcome = await gunDb.verifyOnWire([{
    path: gunDb.websiteUpgradeFulfillmentPath(value.sessionId),
    field: 'updatedAt',
    equals: value.updatedAt,
  }]);
  if (!outcome.ok) {
    throw new Error(`GunJS fulfillment write for session ${value.sessionId} was not verified on the relay (cross-process read-back failed).`);
  }
}

async function receiveOrder(order, options = {}) {
  const sessionId = requireSessionId(order);
  const node = (options.node || sessionNode)(sessionId);
  const existing = await readNode(node, options.timeoutMs);
  if (existing) return { record: existing, created: false, terminal: TERMINAL_STATUSES.has(existing.status) };

  const at = nowIso(options.now);
  const record = {
    sessionId,
    status: 'received',
    slug: String(order.slug || '').trim(),
    siteUrl: String(order.siteUrl || '').trim(),
    customerEmail: String(order.customerEmail || '').trim(),
    businessName: String(order.businessName || '').trim(),
    mainAction: String(order.mainAction || '').trim(),
    receivedAt: at,
    updatedAt: at,
    attempts: 0,
    deliveryState: 'pending',
    deliveryReservedAt: null,
    deliveryReservationId: null,
    deliverySentAt: null,
  };
  await writeState(node, record, options);
  return { record, created: true, terminal: false };
}

async function reserveDelivery(sessionId, reservationId, options = {}) {
  const id = String(reservationId || '').trim();
  if (!id) throw new Error('Website Upgrade delivery reservation requires an ID.');

  const node = (options.node || sessionNode)(sessionId);
  const record = await readNode(node, options.timeoutMs);
  if (!record) throw new Error(`Unknown Website Upgrade fulfillment session: ${sessionId}`);

  if (
    TERMINAL_STATUSES.has(record.status)
    || record.deliverySentAt
    || record.deliveryReservedAt
  ) {
    return { record, reserved: false };
  }

  const at = nowIso(options.now);
  const next = {
    ...record,
    deliveryState: 'reserved',
    deliveryReservedAt: at,
    deliveryReservationId: id,
    updatedAt: at,
  };
  await writeState(node, next, options);
  return { record: next, reserved: true };
}

async function transitionOrder(sessionId, status, details = {}, options = {}) {
  if (!VALID_STATUSES.has(status)) throw new Error(`Invalid Website Upgrade fulfillment status: ${status}`);
  const node = (options.node || sessionNode)(sessionId);
  const record = await readNode(node, options.timeoutMs);
  if (!record) throw new Error(`Unknown Website Upgrade fulfillment session: ${sessionId}`);
  if (TERMINAL_STATUSES.has(record.status) && record.status !== status) return record;

  const at = nowIso(options.now);
  const next = { ...record, ...details, status, updatedAt: at };
  if (status === 'processing') next.attempts = Number(record.attempts || 0) + 1;
  if (status === 'delivered') {
    if (!next.deliverySentAt) next.deliverySentAt = at;
    next.deliveryState = 'sent';
  }
  await writeState(node, next, options);
  return next;
}

function shouldDeliver(record) {
  return Boolean(
    record
    && !TERMINAL_STATUSES.has(record.status)
    && !record.deliveryReservedAt
    && !record.deliverySentAt
  );
}

module.exports = {
  TERMINAL_STATUSES,
  readNode,
  receiveOrder,
  reserveDelivery,
  shouldDeliver,
  transitionOrder,
  writeNode,
};
