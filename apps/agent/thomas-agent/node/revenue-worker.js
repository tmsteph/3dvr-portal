const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { acknowledgedDeliveryCount, createProspect, getProspect, openLedger, startRun, finishRun, transitionProspect } = require('./revenue-ledger');
const { deliverProspect } = require('./revenue-delivery');
const { consumeInboxState } = require('./revenue-inbox-consumer');
const { projectPendingCrm } = require('./revenue-crm-projection');

function releaseSha() {
  return String(process.env.THREEDVR_RELEASE_SHA || 'unknown').trim();
}

function enabled(value) {
  return /^(1|true|yes|on)$/i.test(String(value || ''));
}

function parseSendLimit(value, fallback) {
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value.trim())) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function loadCandidate(filePath = process.env.THREEDVR_REVENUE_CANDIDATE_FILE) {
  if (!filePath) return null;
  const candidate = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    throw new Error('Revenue candidate must be an object');
  }
  for (const field of ['name', 'contact', 'sourceUrl', 'subject', 'body', 'attemptId']) {
    if (typeof candidate[field] !== 'string' || !candidate[field].trim()) {
      throw new Error(`Revenue candidate requires a non-empty string for ${field}`);
    }
  }
  if (candidate.campaignId !== undefined && (typeof candidate.campaignId !== 'string' || !candidate.campaignId.trim())) {
    throw new Error('Revenue candidate requires a non-empty string for campaignId');
  }
  const source = new URL(candidate.sourceUrl);
  if (!['http:', 'https:'].includes(source.protocol) || source.username || source.password) {
    throw new Error('Revenue candidate requires an HTTP(S) source URL without credentials');
  }
  return candidate;
}

// Draft-only bridge. The caller supplies an existing qualified prospect, the
// exact locally retained candidate, and a trusted private-queue status reader.
// Never take a reader or a terminal receipt from an untrusted task payload.
async function recordOperatorDraft(db, { prospectId, taskId, candidate } = {}, { readTask } = {}) {
  if (typeof taskId !== 'string' || !/^operator-http-[a-zA-Z0-9_-]{1,200}$/.test(taskId)
    || typeof readTask !== 'function') throw new Error('Trusted Operator task readback required');
  const prospect = getProspect(db, prospectId);
  if (!prospect || !['verified', 'drafted'].includes(prospect.state)) {
    throw new Error('Existing qualified prospect required');
  }
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)
    || candidate.name !== prospect.name || candidate.contact !== prospect.contact
    || candidate.sourceUrl !== prospect.source_url
    || (candidate.campaignId || 'market-research') !== prospect.campaign_id
    || ['subject', 'body', 'attemptId'].some(key => typeof candidate[key] !== 'string' || !candidate[key].trim())) {
    throw new Error('Exact retained draft must match the qualified prospect');
  }
  // Snapshot before asynchronous readback; use the same fingerprint as no-send
  // candidate inspection. Persist no message body and never mark it approved.
  const fingerprint = createHash('sha256').update(JSON.stringify(candidate)).digest('hex');
  const terminal = await readTask(taskId);
  if (terminal?.id !== taskId || terminal.status !== 'completed'
    || typeof terminal.workerDeviceId !== 'string' || !terminal.workerDeviceId.trim()
    || typeof terminal.resultText !== 'string' || terminal.resultTruncated === true) throw new Error('Completed attributable Operator task required');
  // The signed status response exposes updatedAt as the terminal snapshot time.
  // Require attributable chronology before advancing the canonical ledger.
  const times = ['createdAt', 'startedAt', 'updatedAt'].map(key =>
    typeof terminal[key] === 'string' && terminal[key].trim() ? Date.parse(terminal[key]) : NaN);
  if (!times.every(Number.isFinite) || times[0] > times[1] || times[1] > times[2]) {
    throw new Error('Completed Operator task requires ordered execution timestamps');
  }
  let receipt;
  try { receipt = JSON.parse(terminal.resultText); } catch {}
  if (receipt?.kind !== 'operator_draft_prepared' || receipt.prospectId !== prospectId
    || receipt.fingerprint !== fingerprint || receipt.approvalRequired !== true) {
    throw new Error('Operator receipt does not match the exact draft');
  }
  return transitionProspect(db, {
    prospectId, toState: 'drafted', type: 'operator_draft_prepared',
    idempotencyKey: taskId + ':drafted',
    payload: { taskId, approvalRequired: true, draft: { fingerprint }, workerDeviceId: terminal.workerDeviceId },
  });
}

function prepareCandidate(db, candidate, { verifyQualification } = {}) {
  // A syntactically valid source URL or an approved message is not buyer
  // qualification. Only a trusted runtime dependency may attest the candidate.
  let qualified = false;
  try {
    qualified = typeof verifyQualification === 'function' && verifyQualification(candidate) === true;
  } catch {}
  if (!qualified) throw new Error('Independent prospect qualification required');
  const created = createProspect(db, {
    name: candidate.name,
    contact: candidate.contact,
    sourceUrl: candidate.sourceUrl,
    campaignId: candidate.campaignId || 'market-research',
  });
  let prospect = created.prospect;
  // Contact deduplication may return a record from another buyer or campaign.
  // Never attribute an approved draft or its quota to that different record.
  if (prospect.name !== candidate.name.trim() || prospect.contact !== candidate.contact.trim()
    || prospect.source_url !== candidate.sourceUrl.trim()
    || prospect.campaign_id !== (candidate.campaignId || 'market-research').trim()) {
    throw new Error('Existing prospect identity or campaign differs; reconciliation required');
  }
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

async function sendCandidate() {
  // The existing CLI only returns process success, not a provider-backed
  // receipt. Do not attempt a real send until a trusted adapter is wired.
  throw new Error('Provider-backed delivery adapter is not configured');
}

// This worker handles new-prospect delivery; use a trusted, explicit business
// timezone for every candidate until relationship-specific policy is wired.
// Never derive the clock or timezone from the candidate payload.
function businessWindow(options) {
  try {
    const zone = options.businessTimeZone;
    if (typeof zone !== 'string' || !zone.trim()) return null;
    const now = typeof options.clock === 'function' ? options.clock() : new Date();
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) return null;
    const hour = Number(new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hour: '2-digit', hourCycle: 'h23'
    }).formatToParts(now).find(part => part.type === 'hour')?.value);
    return Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour >= 8 && hour < 18 : null;
  } catch { return null; }
}

async function deliverCandidate(db, options = {}) {
  if (!enabled(process.env.THREEDVR_REVENUE_DELIVERY_ENABLED)) {
    // A configured candidate can be inspected before delivery is enabled.
    // Persist only a fingerprint/status in the existing run receipt: no
    // contact details, message body, CRM changes, reservations or approval.
    try {
      const candidate = loadCandidate();
      if (!candidate) return { attempted: 0, sends: 0, disabled: true };
      return {
        attempted: 0, sends: 0, disabled: true,
        draft: {
          status: 'awaiting_review',
          fingerprint: createHash('sha256').update(JSON.stringify(candidate)).digest('hex'),
          qualificationVerified: false,
          approvalVerified: false,
        },
      };
    } catch {
      return { attempted: 0, sends: 0, disabled: true, error: 'Configured candidate cannot be parsed or is incomplete' };
    }
  }
  const candidate = loadCandidate();
  if (!candidate) return { attempted: 0, sends: 0, reason: 'no candidate' };
  if (typeof options.send !== 'function') {
    return { attempted: 0, sends: 0, error: 'Provider-backed delivery adapter is not configured' };
  }
  // Approval must come from a trusted runtime dependency, never the candidate file.
  // Bind it to the exact outgoing payload and attempt; a promise/truthy object
  // is not approval. Production remains disabled until a verifier is wired.
  const approvedCandidate = Object.freeze({ ...candidate });
  let approved = false;
  try {
    approved = typeof options.verifyApproval === 'function'
      && options.verifyApproval(approvedCandidate) === true;
  } catch {
    // Fail closed when approval storage is unavailable.
  }
  if (!approved) {
    return { attempted: 0, sends: 0, error: 'Independent message approval required' };
  }
  const windowOpen = businessWindow(options);
  if (windowOpen === null) {
    return { attempted: 0, sends: 0, error: 'Trusted revenue business timezone and clock required' };
  }
  if (!windowOpen) {
    return { attempted: 0, sends: 0, reason: 'outside revenue business hours' };
  }
  const startOfUtcDay = new Date();
  startOfUtcDay.setUTCHours(0, 0, 0, 0);
  const dailyLimit = parseSendLimit(process.env.THREEDVR_REVENUE_DAILY_SEND_LIMIT, 1);
  const campaignLimit = parseSendLimit(process.env.THREEDVR_REVENUE_CAMPAIGN_SEND_LIMIT, 10);
  if (dailyLimit === null || campaignLimit === null) {
    return { attempted: 0, sends: 0, error: 'Invalid revenue send quota configuration' };
  }
  const dailySent = acknowledgedDeliveryCount(db, { since: startOfUtcDay.toISOString() });
  const campaignSent = acknowledgedDeliveryCount(db, { since: '1970-01-01T00:00:00.000Z', campaignId: candidate.campaignId || 'market-research' });
  if (dailySent >= dailyLimit || campaignSent >= campaignLimit) {
    return { attempted: 0, sends: 0, reason: 'quota exhausted', dailySent, dailyLimit, campaignSent, campaignLimit };
  }
  const prepared = prepareCandidate(db, approvedCandidate, { verifyQualification: options.verifyQualification });
  if (!prepared.eligible) {
    return { attempted: 0, sends: 0, reason: prepared.reason || 'candidate not eligible', prospectId: prepared.prospect.id };
  }
  const result = await deliverProspect(
    db,
    { prospectId: prepared.prospect.id, attemptId: candidate.attemptId, quota: { dailyLimit, campaignLimit } },
    () => {
      if (businessWindow(options) !== true) throw new Error('Revenue business window closed before sender invocation');
      return options.send(approvedCandidate);
    },
  );
  if (result.quotaExhausted) {
    return { attempted: 0, sends: 0, reason: 'quota exhausted', dailySent, dailyLimit, campaignSent, campaignLimit };
  }
  return {
    attempted: 1,
    sends: result.prospect.state === 'sent' && !result.replayed ? 1 : 0,
    prospectId: prepared.prospect.id,
    state: result.prospect.state,
    error: result.error || '',
  };
}

async function run(triggerId = process.env.THREEDVR_TRIGGER_ID || `manual:${Date.now()}`, options = {}) {
  const db = openLedger();
  try {
    const started = startRun(db, { triggerId, releaseSha: releaseSha() });
    if (started.replayed) return { ...started.run, replayed: true };
    let inbox = null;
    let delivery = null;
    let crm = null;
    let error = '';
    try {
      inbox = consumeInboxState(db, process.env.THREEDVR_INBOX_STATE_FILE);
      // A failed inbox projection may hide an opt-out or reply. Fail closed
      // before any delivery, but still project already-persisted CRM events.
      delivery = inbox.errors.length
        ? { attempted: 0, sends: 0, error: 'Inbox projection incomplete; reconciliation required' }
        : await deliverCandidate(db, options);
      crm = /^(1|true|yes|on)$/i.test(String(process.env.THREEDVR_CRM_PROJECTION_ENABLED || ''))
        ? await projectPendingCrm(db, options.crm || {})
        : { attempted: 0, succeeded: 0, failed: 0, disabled: true };
    } catch (failure) {
      // A rejected reservation or failed projection must not strand a run in
      // "running". Missing delivery results are unknown, not zero sends.
      error = String(failure?.message || failure);
    }
    const failed = error || inbox?.errors?.length || crm?.failed || delivery?.error;
    const finished = finishRun(db, {
      runId: started.run.id,
      status: failed ? 'failed' : 'succeeded',
      summary: {
        mode: delivery ? (delivery.disabled ? 'no-send-canary' : 'bounded-delivery') : 'incomplete',
        sends: delivery?.sends ?? null,
        delivery,
        inbox,
        crm,
        ...(error ? { error } : {}),
      },
    });
    return { ...finished, replayed: false };
  } finally {
    db.close();
  }
}

if (require.main === module) {
  run(process.argv[2])
    .then(result => { console.log(JSON.stringify(result, null, 2)); process.exit(result.status === 'succeeded' ? 0 : 1); })
    .catch(error => { console.error(error); process.exit(1); });
}

module.exports = { deliverCandidate, loadCandidate, prepareCandidate, recordOperatorDraft, run, sendCandidate };
