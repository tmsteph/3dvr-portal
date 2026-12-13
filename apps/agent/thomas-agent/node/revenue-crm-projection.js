const { finishProjection, getProspect, pendingProjections } = require('./revenue-ledger');
const { buildLeadId, writeCrmSync } = require('./crm-sync');

function remoteProjectionRoots() {
  const Gun = require('gun');
  const { createPeerTools, RELAY } = require('./gun-db');
  const relay = process.env.THREEDVR_GUN_RELAY || RELAY;
  let WebSocketImpl = null;
  try { WebSocketImpl = require('ws'); } catch { WebSocketImpl = null; }
  const gunOptions = {
    peers: [relay],
    axe: false,
    multicast: false,
    rad: false,
    radisk: false,
    localStorage: false,
    stats: false,
  };
  if (WebSocketImpl) gunOptions.WebSocket = WebSocketImpl;
  const gun = Gun(gunOptions);
  // Peer gate + cross-process verification for this instance, handed to
  // writeCrmSync so projection writes fail loudly instead of counting
  // local put acks as delivery (2026-12-11 Gun writer audit).
  const tools = createPeerTools(gun, relay);
  return {
    crmRoot: gun.get('3dvr-crm'),
    touchRoot: gun.get(process.env.THREEDVR_GUN_PORTAL_ROOT || '3dvr-portal').get('crm-touch-log'),
    peerGate: tools.waitForPeer,
    verify: tools.verifyOnWire,
  };
}

function paymentReceiptFor(event = {}) {
  // A quote, proposal, subscription ID or arbitrary amount is not a payment.
  // The canonical producer must authenticate the receipt before recording this event.
  if (event.type !== 'payment_succeeded') return null;
  let payload;
  try { payload = JSON.parse(event.payload_json || '{}'); } catch { return null; }
  const payment = payload?.payment;
  if (!payment || typeof payment !== 'object' || Array.isArray(payment)) return null;
  const rawAmount = payment.amount_cents ?? payment.amountCents ?? payment.amount_paid;
  const amountCents = typeof rawAmount === 'number' ? rawAmount : NaN;
  const currency = String(payment.currency || 'usd').trim().toUpperCase();
  const rawPaidAt = payment.paid_at ?? payment.paidAt;
  const rawIntentId = payment.payment_intent_id ?? payment.paymentIntentId;
  const paidAt = typeof rawPaidAt === 'string' ? rawPaidAt.trim() : '';
  const paymentIntentId = typeof rawIntentId === 'string' ? rawIntentId.trim() : '';
  const rawRecurring = payment.recurring_cents ?? payment.recurringCents ?? payment.plan_amount_cents;
  const recurringCents = typeof rawRecurring === 'number' ? rawRecurring : NaN;
  const hasAmount = Number.isSafeInteger(amountCents) && amountCents > 0;
  const hasRecurring = Number.isSafeInteger(recurringCents) && recurringCents >= 0;
  if (!hasAmount || !paymentIntentId || !paidAt || !Number.isFinite(Date.parse(paidAt))) return null;
  return {
    amountCents: hasAmount ? amountCents : null,
    amount: hasAmount ? `${currency} ${(amountCents / 100).toFixed(2)}` : '',
    currency,
    paidAt,
    recurringCents: hasRecurring ? recurringCents : null,
    recurringValue: hasRecurring ? `${currency} ${(recurringCents / 100).toFixed(2)}` : '',
    plan: String(payment.plan || payment.plan_name || '').trim(),
    paymentIntentId,
    subscriptionId: String(payment.subscription_id || payment.subscriptionId || '').trim(),
  };
}

// Outbox retries project canonical historical payment evidence, not just the
// event being acknowledged. A prior payment is not proof of an active plan.
// Refunds and renewal status require a separate authenticated billing event.
function latestPaymentReceipt(db, prospectId) {
  const events = db.prepare("SELECT * FROM revenue_events WHERE prospect_id = ? AND type = 'payment_succeeded' ORDER BY created_at DESC, rowid DESC").all(prospectId);
  let latest = null;
  for (const event of events) {
    const receipt = paymentReceiptFor(event);
    if (receipt && (!latest || Date.parse(receipt.paidAt) > Date.parse(latest.paidAt))) latest = receipt;
  }
  return latest;
}

function recordFor(prospect, event, now, paymentReceipt = paymentReceiptFor(event)) {
  const doNotContact = ['suppressed', 'bounced'].includes(prospect.state);
  const crmStatus = doNotContact ? (prospect.state === 'suppressed' ? 'Closed' : 'Lost') : paymentReceipt ? 'Paid Customer' : ({
    prospect: 'Lead', verified: 'Lead', drafted: 'Lead', eligible: 'Lead',
    sent: 'Warm - Waiting', replied: 'Warm - Discovery', bounced: 'Lost',
    failed: 'Lost', suppressed: 'Closed',
  }[prospect.state] || 'Lead');
  const nextBestAction = doNotContact ? 'Do not contact.' : paymentReceipt
    ? 'Activate the customer after verifying current billing status, deliver value, and capture proof/outcome. Do not schedule a sales follow-up because payment occurred.'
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
  return {
    id: `revenue-event-${event.id}`,
    recordId,
    crmRecordId: recordId,
    contactName: prospect.name,
    type: 'note',
    touchType: event.type,
    summary: `${event.from_state || 'import'} -> ${event.to_state}`,
    source: '3dvr-revenue-ledger',
    created: event.created_at,
    updated: now,
  };
}

async function projectPendingCrm(db, options = {}) {
  const write = options.write || writeCrmSync;
  const writeOptions = options.writeOptions || (options.write ? {} : remoteProjectionRoots());
  const rows = pendingProjections(db, options.limit || 100);
  const result = { attempted: rows.length, succeeded: 0, failed: 0, errors: [] };
  for (const row of rows) {
    const prospect = getProspect(db, row.prospect_id);
    const event = db.prepare('SELECT * FROM revenue_events WHERE id = ?').get(row.event_id);
    try {
      if (!(prospect && event)) throw new Error('Projection references missing canonical data');
      const now = new Date().toISOString();
      const response = await write({ records: [recordFor(prospect, event, now, latestPaymentReceipt(db, prospect.id))], touches: [touchFor(prospect, event, now)] }, writeOptions);
      if (response?.errors?.length) throw new Error(response.errors.join('; '));
      if (response?.records !== 1 || response?.touches !== 1) {
        throw new Error('CRM projection incomplete: expected one record and one touch receipt');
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
