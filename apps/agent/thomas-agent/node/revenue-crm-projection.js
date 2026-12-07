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
  const amountCents = typeof rawAmount === 'number' || (typeof rawAmount === 'string' && /^\d+$/.test(rawAmount.trim())) ? Number(rawAmount) : NaN;
  const currency = String(payment.currency || 'usd').trim().toUpperCase();
  const paidAt = String(payment.paid_at || payment.paidAt || payment.created_at || event.created_at || '').trim();
  const recurringCents = Number(payment.recurring_cents ?? payment.recurringCents ?? payment.plan_amount_cents);
  const hasAmount = Number.isSafeInteger(amountCents) && amountCents > 0;
  const hasRecurring = Number.isFinite(recurringCents) && recurringCents >= 0;
  const reference = value => typeof value === 'string' ? value.trim() : '';
  const paymentIntentId = reference(payment.payment_intent_id) || reference(payment.paymentIntentId);
  const invoiceId = reference(payment.invoice_id) || reference(payment.invoiceId);
  // A ledger event is not sufficient evidence of collected revenue without a receipt reference.
  if (!hasAmount || (!paymentIntentId && !invoiceId)) return null;
  return {
    amountCents: hasAmount ? amountCents : null,
    amount: hasAmount ? `${currency} ${(amountCents / 100).toFixed(2)}` : '',
    currency,
    paidAt,
    recurringCents: hasRecurring ? recurringCents : null,
    recurringValue: hasRecurring ? `${currency} ${(recurringCents / 100).toFixed(2)}` : '',
    plan: String(payment.plan || payment.plan_name || '').trim(),
    paymentIntentId,
    invoiceId,
    subscriptionId: String(payment.subscription_id || payment.subscriptionId || '').trim(),
  };
}

// Projection retries must derive paid history from the canonical ledger, not
// the particular outbox event being acknowledged. Rowid breaks same-ms ties.
function latestPaymentReceipt(db, prospectId) {
  const events = db.prepare("SELECT * FROM revenue_events WHERE prospect_id = ? AND type = 'payment_succeeded' ORDER BY created_at DESC, rowid DESC").all(prospectId);
  for (const event of events) {
    const receipt = paymentReceiptFor(event);
    if (receipt) return receipt;
  }
  return null;
}

function recordFor(prospect, event, now, paymentReceipt = paymentReceiptFor(event)) {
  const doNotContact = ['suppressed', 'bounced'].includes(prospect.state);
  const crmStatus = doNotContact ? (prospect.state === 'suppressed' ? 'Closed' : 'Lost') : paymentReceipt ? 'Paid Customer' : ({
    prospect: 'Lead', verified: 'Lead', drafted: 'Lead', eligible: 'Lead',
    sent: 'Warm - Waiting', replied: 'Warm - Discovery', bounced: 'Lost',
    failed: 'Lost', suppressed: 'Closed',
  }[prospect.state] || 'Lead');
  const nextBestAction = doNotContact ? 'Do not contact.' : paymentReceipt
    ? 'Activate the customer, deliver value, and capture proof/outcome. Do not schedule a sales follow-up because payment occurred.'
    : ({
      prospect: 'Verify public source, fit and contact route before drafting.',
      verified: 'Prepare a proposal-only draft for human review.',
      drafted: 'Await human review of the exact recipient and message. Do not send or schedule outreach.',
      eligible: 'Eligibility is not approval. Require authenticated approval of the exact recipient and message before any delivery.',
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
    ...((paymentReceipt || doNotContact || ['prospect', 'verified', 'drafted', 'eligible'].includes(prospect.state)) ? { nextFollowUp: '' } : {}),
    ...(paymentReceipt ? {
      lastPaymentAmountCents: paymentReceipt.amountCents,
      lastPaymentAmount: paymentReceipt.amount,
      lastPaymentCurrency: paymentReceipt.currency,
      lastPaymentAt: paymentReceipt.paidAt,
      recurringPlanValueCents: paymentReceipt.recurringCents,
      recurringPlanValue: paymentReceipt.recurringValue,
      billingPlan: paymentReceipt.plan,
      stripePaymentIntentId: paymentReceipt.paymentIntentId,
      stripeInvoiceId: paymentReceipt.invoiceId,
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
    let failureCode = 'crm_projection_failed';
    try {
      if (!(prospect && event)) {
        failureCode = 'crm_canonical_data_missing';
        throw new Error(failureCode);
      }
      const now = new Date().toISOString();
      const response = await write({ records: [recordFor(prospect, event, now, latestPaymentReceipt(db, prospect.id))], touches: [touchFor(prospect, event, now)] }, writeOptions);
      if (response?.errors?.length) throw new Error(failureCode);
      if (!response || response.records !== 1 || response.touches !== 1 || !Array.isArray(response.errors)) {
        failureCode = 'crm_projection_unacknowledged';
        throw new Error(failureCode);
      }
      finishProjection(db, { id: row.id, status: 'succeeded' });
      result.succeeded += 1;
    } catch {
      // Writer exceptions and response errors may contain private customer data.
      // Persist only locally selected codes, never text supplied by the writer.
      finishProjection(db, { id: row.id, status: 'failed', error: failureCode });
      result.failed += 1;
      result.errors.push(failureCode);
    }
  }
  return result;
}

module.exports = { paymentReceiptFor, projectPendingCrm, recordFor, remoteProjectionRoots, touchFor };
