const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const { acknowledgedDeliveryCount, createProspect, getProspect, openLedger, resolveLedgerPath, startRun, finishRun, transitionProspect } = require('./revenue-ledger');
const { deliverProspect } = require('./revenue-delivery');
const { consumeInboxState } = require('./revenue-inbox-consumer');
const { projectPendingCrm } = require('./revenue-crm-projection');

function releaseSha() {
  return String(process.env.THREEDVR_RELEASE_SHA || 'unknown').trim();
}

function enabled(value) {
  return /^(1|true|yes|on)$/i.test(String(value || ''));
}

function loadCandidate(filePath = process.env.THREEDVR_REVENUE_CANDIDATE_FILE) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const candidate = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  for (const field of ['name', 'contact', 'sourceUrl', 'subject', 'body', 'attemptId']) {
    if (!String(candidate[field] || '').trim()) throw new Error(`Revenue candidate is missing ${field}`);
  }
  return candidate;
}

function prepareCandidate(db, candidate) {
  const created = createProspect(db, {
    name: candidate.name,
    contact: candidate.contact,
    sourceUrl: candidate.sourceUrl,
    campaignId: candidate.campaignId || 'market-research',
  });
  let prospect = created.prospect;
  if (['sent', 'bounced', 'replied', 'suppressed'].includes(prospect.state)) {
    return { prospect, eligible: false, reason: `terminal state: ${prospect.state}` };
  }
  if (['prospect', 'failed'].includes(prospect.state)) {
    prospect = transitionProspect(db, {
      prospectId: prospect.id,
      toState: 'verified',
      type: 'candidate_verified',
      idempotencyKey: `candidate:${candidate.attemptId}:verified`,
      payload: { sourceUrl: candidate.sourceUrl },
    }).prospect;
  }
  if (['verified', 'drafted'].includes(prospect.state)) {
    prospect = transitionProspect(db, {
      prospectId: prospect.id,
      toState: 'eligible',
      type: 'candidate_eligible',
      idempotencyKey: `candidate:${candidate.attemptId}:eligible`,
      payload: { subject: candidate.subject },
    }).prospect;
  }
  return { prospect: getProspect(db, prospect.id), eligible: prospect.state === 'eligible' };
}

// Candidate files and the delivery flag are not authenticated human approval.
async function sendCandidate() {
  throw new Error('Authenticated human approval required; legacy sender disabled');
}

async function deliverCandidate(db, options = {}) {
  if (!enabled(process.env.THREEDVR_REVENUE_DELIVERY_ENABLED)) {
    return { attempted: 0, sends: 0, disabled: true };
  }
  // Unresolved sends could have consumed the quota. Pause all new delivery,
  // not just the same prospect; no-send inbox/CRM maintenance remains possible.
  if (db.prepare("SELECT 1 FROM delivery_attempts WHERE status = 'in_flight' LIMIT 1").get()) {
    return { attempted: 0, sends: 0, deliveryUncertain: true,
      error: 'Unresolved delivery reservation; reconciliation required' };
  }
  // Reject the disabled real transport before opening any candidate file.
  // Malformed or inaccessible drafts must not interrupt inbox/CRM maintenance
  // or make the run claim an unknown send count when no send was possible.
  // Only isolated in-process tests inject a fake sender.
  if (typeof options.send !== 'function') {
    return { attempted: 0, sends: 0, error: 'Authenticated human approval required; legacy sender disabled' };
  }
  const candidate = loadCandidate();
  if (!candidate) return { attempted: 0, sends: 0, reason: 'no candidate' };
  const startOfUtcDay = new Date();
  startOfUtcDay.setUTCHours(0, 0, 0, 0);
  const dailyLimit = Number.parseInt(process.env.THREEDVR_REVENUE_DAILY_SEND_LIMIT || '1', 10);
  const campaignLimit = Number.parseInt(process.env.THREEDVR_REVENUE_CAMPAIGN_SEND_LIMIT || '10', 10);
  const dailySent = acknowledgedDeliveryCount(db, { since: startOfUtcDay.toISOString() });
  const campaignSent = acknowledgedDeliveryCount(db, { since: '1970-01-01T00:00:00.000Z', campaignId: candidate.campaignId || 'market-research' });
  if (dailySent >= dailyLimit || campaignSent >= campaignLimit) {
    return { attempted: 0, sends: 0, reason: 'quota exhausted', dailySent, dailyLimit, campaignSent, campaignLimit };
  }
  const prepared = prepareCandidate(db, candidate);
  if (!prepared.eligible) {
    return { attempted: 0, sends: 0, reason: prepared.reason || 'candidate not eligible', prospectId: prepared.prospect.id };
  }
  const result = await deliverProspect(
    db,
    { prospectId: prepared.prospect.id, attemptId: candidate.attemptId },
    () => options.send(candidate),
  );
  return {
    attempted: 1,
    sends: result.deliveryUncertain ? null : (result.prospect.state === 'sent' && !result.replayed ? 1 : 0),
    deliveryUncertain: result.deliveryUncertain === true,
    prospectId: prepared.prospect.id,
    state: result.prospect.state,
    error: result.error || '',
  };
}

// Serialize worker admission across distinct triggers on this ledger. No
// transaction is held across network I/O. A running receipt is a durable
// barrier, not a lease: a crash requires independent reconciliation.
function claimWorkerRun(db, triggerId) {
  const trigger = String(triggerId || '').trim();
  if (!trigger) throw new Error('triggerId is required');
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db.prepare('SELECT * FROM revenue_runs WHERE trigger_id = ?').get(trigger);
    const active = existing ? null : db.prepare("SELECT id FROM revenue_runs WHERE status = 'running' ORDER BY started_at, id LIMIT 1").get();
    const result = existing ? { run: existing, replayed: true }
      : active ? { blocked: true, activeRunId: active.id }
      : startRun(db, { triggerId: trigger, releaseSha: releaseSha() });
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

async function run(triggerId = process.env.THREEDVR_TRIGGER_ID || `manual:${Date.now()}`, options = {}) {
  const db = openLedger();
  try {
    const started = claimWorkerRun(db, triggerId);
    if (started.blocked) return { status: 'blocked', reason: 'active_run_requires_reconciliation', activeRunId: started.activeRunId, replayed: false, sends: 0 };
    if (started.replayed) return { ...started.run, replayed: true };
    const deliveryEnabled = enabled(process.env.THREEDVR_REVENUE_DELIVERY_ENABLED);
    let phase = 'inbox';
    let inbox = null;
    let delivery = null;
    let crm = null;
    let unexpected = null;
    try {
      inbox = consumeInboxState(db, process.env.THREEDVR_INBOX_STATE_FILE);
      phase = 'delivery';
      // Projection failures can hide a reply or suppression event. Do not
      // admit delivery while inbox reconciliation is incomplete; still drain
      // already-persisted CRM events.
      delivery = inbox.errors.length
        ? { attempted: 0, sends: 0, error: 'Inbox projection incomplete; reconciliation required' }
        : await deliverCandidate(db, options);
      phase = 'crm';
      crm = enabled(process.env.THREEDVR_CRM_PROJECTION_ENABLED)
        ? await projectPendingCrm(db, options.crm || {})
        : { attempted: 0, succeeded: 0, failed: 0, disabled: true };
    } catch {
      // Do not persist arbitrary exception text (it can contain customer data).
      // A delivery exception may occur after a transport side effect.
      unexpected = { code: 'unexpected_worker_failure', phase };
    }
    const failed = unexpected || inbox?.errors.length || crm?.failed || delivery?.error;
    const finished = finishRun(db, {
      runId: started.run.id,
      status: failed ? 'failed' : 'succeeded',
      summary: {
        mode: deliveryEnabled ? 'bounded-delivery' : 'no-send-canary',
        sends: delivery ? delivery.sends : (!deliveryEnabled || phase === 'inbox' ? 0 : null),
        delivery,
        inbox,
        crm,
        ...(unexpected ? { error: unexpected } : {}),
      },
    });
    return { ...finished, replayed: false };
  } finally {
    db.close();
  }
}

// A diagnostic snapshot, not a recovery action. A running row may still have
// a live owner, and attempts are not linked to runs in the current schema.
function reconciliationReport(filePath = resolveLedgerPath()) {
  const db = new DatabaseSync(filePath, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA query_only = ON; BEGIN');
    const running = db.prepare("SELECT count(*) AS total FROM revenue_runs WHERE status = 'running'").get().total;
    const inFlight = db.prepare("SELECT count(*) AS total FROM delivery_attempts WHERE status = 'in_flight'").get().total;
    const runs = db.prepare("SELECT id, started_at FROM revenue_runs WHERE status = 'running' ORDER BY started_at, id LIMIT 100").all();
    const attempts = db.prepare("SELECT id, prospect_id, created_at FROM delivery_attempts WHERE status = 'in_flight' ORDER BY created_at, id LIMIT 100").all();
    // Report potential historical plain/mailto key pairs without exposing the
    // contact strings or changing either prospect. This is deliberately a
    // conservative key-shape diagnostic, not identity verification or a merge.
    const aliasJoin = "FROM prospects a JOIN prospects b ON b.contact_key = 'contact:mailto:' || substr(a.contact_key, 9) WHERE a.contact_key GLOB 'contact:*@*' AND a.contact_key NOT GLOB 'contact:mailto:*'";
    const aliasTotal = db.prepare("SELECT count(*) AS total " + aliasJoin).get().total;
    const aliasRows = db.prepare("SELECT a.id AS plain_id, a.state AS plain_state, b.id AS mailto_id, b.state AS mailto_state " + aliasJoin + " ORDER BY a.id, b.id LIMIT 100").all();
    const report = {
      mode: 'read-only-reconciliation',
      potentialAliasPairs: { total: aliasTotal, rows: aliasRows, truncated: aliasTotal > aliasRows.length },
      running: { total: running, rows: runs, truncated: running > runs.length },
      inFlight: { total: inFlight, rows: attempts, truncated: inFlight > attempts.length },
      ownershipVerified: false,
      transportVerified: false,
      sends: null,
      action: 'Verify worker ownership, transport evidence, and potential contact aliases independently; do not automatically replay or merge.',
    };
    db.exec('COMMIT');
    return report;
  } finally { db.close(); }
}

if (require.main === module && process.argv[2] === '--reconcile-report') {
  try {
    if (process.argv.length !== 3) throw new Error('Unexpected arguments');
    console.log(JSON.stringify(reconciliationReport(), null, 2));
  } catch {
    console.error('Read-only reconciliation report unavailable');
    process.exitCode = 1;
  }
} else if (require.main === module) {
  run(process.argv[2])
    .then(result => { console.log(JSON.stringify(result, null, 2)); process.exit(result.status === 'succeeded' ? 0 : 1); })
    .catch(error => { console.error(error); process.exit(1); });
}

module.exports = { deliverCandidate, loadCandidate, prepareCandidate, reconciliationReport, run, sendCandidate };
