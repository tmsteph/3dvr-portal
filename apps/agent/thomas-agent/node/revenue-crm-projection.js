const { finishProjection, getProspect, pendingProjections } = require('./revenue-ledger');
const { buildLeadId, writeCrmSync } = require('./crm-sync');

function remoteProjectionRoots() {
  const Gun = require('gun');
  const gun = Gun({
    peers: [process.env.THREEDVR_GUN_RELAY || 'wss://portal.3dvr.tech/gun-relay'],
    axe: false,
    multicast: false,
    rad: false,
    radisk: false,
    localStorage: false,
    stats: false,
  });
  return {
    crmRoot: gun.get('3dvr-crm'),
    touchRoot: gun.get(process.env.THREEDVR_GUN_PORTAL_ROOT || '3dvr-portal').get('crm-touch-log'),
  };
}

function paymentReceiptFor(event = {}) {
  if (event.type !== 'payment_succeeded') return null;
  let payload = {};
  try { payload = JSON.parse(event.payload_json || '{}'); } catch {}
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const payment = payload.payment && typeof payload.payment === 'object' ? payload.payment : payload;
  if (Array.isArray(payment)) return null;
  const rawAmount = payment.amount_cents ?? payment.amountCents ?? payment.amount_paid ?? payment.amount_total;
  const amountCents = typeof rawAmount === 'number' || (typeof rawAmount === 'string' && /^\d+$/.test(rawAmount)) ? Number(rawAmount) : NaN;
  const currency = String(payment.currency || 'usd').trim().toUpperCase();
  const paidAt = String(payment.paid_at || payment.paidAt || payment.created_at || event.created_at || '').trim();
  const recurringCents = Number(payment.recurring_cents ?? payment.recurringCents ?? payment.plan_amount_cents);
  const hasAmount = Number.isSafeInteger(amountCents) && amountCents > 0;
  const hasRecurring = Number.isFinite(recurringCents) && recurringCents >= 0;
  if (!hasAmount) return null;
  return {
    amountCents: hasAmount ? amountCents : null,
    amount: hasAmount ? `${currency} ${(amountCents / 100).toFixed(2)}` : '',
    currency,
    paidAt,
    recurringCents: hasRecurring ? recurringCents : null,
    recurringValue: hasRecurring ? `${currency} ${(recurringCents / 100).toFixed(2)}` : '',
    plan: String(payment.plan || payment.plan_name || '').trim(),
    paymentIntentId: String(payment.payment_intent_id || payment.paymentIntentId || '').trim(),
    subscriptionId: String(payment.subscription_id || payment.subscriptionId || '').trim(),
  };
}

function verifiedPaymentReceipt(prospect, event, verifyPayment) {
  const receipt = paymentReceiptFor(event);
  if (!receipt || typeof verifyPayment !== 'function'
    || verifyPayment({ prospect, event, receipt }) !== true) {
    throw new Error('Independently verified payment receipt required for CRM projection');
  }
  return receipt;
}

function recordFor(prospect, event, now, options = {}) {
  // Reconcile the exact current payment even if a newer acknowledged payment
  // will supply the displayed billing fields.
  let paymentReceipt = event.type === 'payment_succeeded'
    ? verifiedPaymentReceipt(prospect, event, options.verifyPayment) : null;
  const doNotContact = ['suppressed', 'bounced'].includes(prospect.state);
  if (options.paymentEvent && options.paymentEvent.id !== event.id
    && (!doNotContact || paymentReceipt)) {
    paymentReceipt = verifiedPaymentReceipt(prospect, options.paymentEvent, options.verifyPayment);
  }
  const crmStatus = doNotContact ? (prospect.state === 'suppressed' ? 'Closed' : 'Lost') : paymentReceipt ? 'Paid Customer' : ({
    prospect: 'Lead', verified: 'Lead', drafted: 'Lead', eligible: 'Lead',
    sent: 'Warm - Waiting', replied: 'Warm - Discovery', bounced: 'Lost',
    failed: 'Lost', suppressed: 'Closed',
  }[prospect.state] || 'Lead');
  const nextBestAction = doNotContact ? 'Do not contact.' : paymentReceipt
    ? 'Activate the customer, deliver value, and capture proof/outcome. Do not schedule a sales follow-up because payment occurred.'
    : ({
      sent: 'Wait for reply or a genuinely new material reason to contact. Do not schedule an automatic sales follow-up.',
      replied: 'Continue discovery from the customer reply.',
      bounced: 'Do not contact.',
      suppressed: 'Do not contact.',
    }[prospect.state] || 'Follow the canonical revenue state machine.');
  const paymentSignal = paymentReceipt
    ? `Successful payment${paymentReceipt.amount ? `: ${paymentReceipt.amount}` : ''}${paymentReceipt.plan ? ` (${paymentReceipt.plan})` : ''}`
    : '';
  return {
    id: buildLeadId({ name: prospect.name, contact: prospect.contact, link: prospect.source_url }),
    recordType: 'person',
    name: prospect.name,
    company: prospect.name,
    email: /@/.test(prospect.contact) ? prospect.contact.replace(/^mailto:/i, '') : '',
    status: crmStatus,
    canonicalState: prospect.state,
    source: '3dvr-revenue-ledger',
    campaignId: prospect.campaign_id,
    lastSignal: paymentSignal || `Canonical revenue state: ${prospect.state}`,
    nextBestAction,
    created: prospect.created_at,
    updated: now,
    canonicalEventId: event.id,
    ...((paymentReceipt || doNotContact) ? { nextFollowUp: '' } : {}),
    ...(paymentReceipt ? {
      lastPaymentAmountCents: paymentReceipt.amountCents,
      lastPaymentAmount: paymentReceipt.amount,
      lastPaymentCurrency: paymentReceipt.currency,
      lastPaymentAt: paymentReceipt.paidAt,
      recurringPlanValueCents: paymentReceipt.recurringCents,
      recurringPlanValue: paymentReceipt.recurringValue,
      billingPlan: paymentReceipt.plan,
      stripePaymentIntentId: paymentReceipt.paymentIntentId,
      stripeSubscriptionId: paymentReceipt.subscriptionId,
    } : {}),
  };
}

function touchFor(prospect, event, now) {
  const recordId = buildLeadId({ name: prospect.name, contact: prospect.contact, link: prospect.source_url });
  // Preserve a bounded task reference on the immutable event touch, not the
  // mutable lead record. This is a reported correlation ID, not proof that
  // the task ran, the prospect qualified, or the draft was approved.
  let provenance = {};
  if (event.type === 'operator_draft_prepared' && event.to_state === 'drafted') {
    let payload;
    try { payload = JSON.parse(event.payload_json || '{}'); } catch {}
    if (typeof payload?.taskId === 'string'
      && /^operator-http-[a-zA-Z0-9_-]{1,200}$/.test(payload.taskId)
      && payload.approvalRequired === true) {
      provenance = { reportedOperatorTaskId: payload.taskId, approvalRequired: true };
    }
  }
  return {
    id: `revenue-event-${event.id}`,
    recordId,
    crmRecordId: recordId,
    contactName: prospect.name,
    type: 'note',
    touchType: event.type,
    canonicalEventId: event.id,
    ...provenance,
    summary: `${event.from_state || 'import'} -> ${event.to_state}`,
    source: '3dvr-revenue-ledger',
    created: event.created_at,
    updated: now,
  };
}

// Use the ledger's insertion order, not the order in which retries happen.
// An acknowledged projection is only a candidate: re-verify its receipt
// before deriving paid status. Do not consult mutable Gun CRM state.
function latestPaymentEvent(db, prospect, event) {
  if (event.type !== 'payment_succeeded' && ['suppressed', 'bounced'].includes(prospect.state)) return null;
  return db.prepare(`SELECT e.* FROM revenue_events e
    WHERE e.prospect_id = ? AND e.type = 'payment_succeeded'
      AND (e.id = ? OR EXISTS (
        SELECT 1 FROM projection_outbox o WHERE o.event_id = e.id
          AND o.prospect_id = e.prospect_id AND o.destination = 'crm' AND o.status = 'succeeded'
      ))
    ORDER BY e.rowid DESC LIMIT 1`).get(prospect.id, event.id);
}

// Legacy slug IDs are not injective. Check all canonical identities, including
// already acknowledged and not-yet-queued prospects, before any remote write.
// This is a bounded interim guard, not a migration or remote ownership proof.
const MAX_IDENTITY_SCAN = 4096;
function projectionIdentities(db) {
  const prospects = db.prepare('SELECT id, name, contact, source_url FROM prospects LIMIT ?').all(MAX_IDENTITY_SCAN + 1);
  if (prospects.length > MAX_IDENTITY_SCAN) return null;
  const owners = new Map();
  for (const prospect of prospects) {
    const id = buildLeadId({ name: prospect.name, contact: prospect.contact, link: prospect.source_url });
    owners.set(id, owners.has(id) ? null : prospect.id);
  }
  return owners;
}

async function projectPendingCrm(db, options = {}) {
  const rows = pendingProjections(db, options.limit || 100);
  const result = { attempted: rows.length, succeeded: 0, failed: 0, errors: [] };
  // An idle batch has no remote work; do not start a Gun peer or initialize
  // a writer on every empty polling cycle.
  if (!rows.length) return result;
  const write = options.write || writeCrmSync;
  const owners = projectionIdentities(db);
  let writeOptions = options.writeOptions || (options.write ? {} : null);
  for (const row of rows) {
    const prospect = getProspect(db, row.prospect_id);
    const event = db.prepare('SELECT * FROM revenue_events WHERE id = ?').get(row.event_id);
    try {
      if (!(prospect && event)) throw new Error('Projection references missing canonical data');
      if (!owners) throw new Error('CRM identity scan exceeds safe bound; reconciliation required');
      const recordId = buildLeadId({ name: prospect.name, contact: prospect.contact, link: prospect.source_url });
      if (owners.get(recordId) !== prospect.id) {
        throw new Error('Ambiguous CRM record identity; reconciliation required');
      }
      const now = new Date().toISOString();
      const paymentEvent = latestPaymentEvent(db, prospect, event);
      writeOptions ||= remoteProjectionRoots();
      const response = await write({ records: [recordFor(prospect, event, now, { verifyPayment: options.verifyPayment, paymentEvent })], touches: [touchFor(prospect, event, now)] }, writeOptions);
      if (response?.errors?.length) throw new Error(response.errors.join('; '));
      // A resolved promise alone is not proof that both projection writes completed.
      if (!Array.isArray(response?.errors) || response.records !== 1 || response.touches !== 1) {
        throw new Error('CRM projection did not acknowledge both record and touch writes');
      }
      finishProjection(db, { id: row.id, status: 'succeeded' });
      result.succeeded += 1;
    } catch (error) {
      const message = String(error?.message || error);
      finishProjection(db, { id: row.id, status: 'failed', error: message });
      result.failed += 1;
      result.errors.push(message);
    }
  }
  return result;
}

module.exports = { paymentReceiptFor, projectPendingCrm, recordFor, remoteProjectionRoots, touchFor };
