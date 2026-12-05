const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { statSync } = require('node:fs');
const { getProspect, transitionProspect } = require('./revenue-ledger');

const taskDigest = text => createHash('sha256').update(text).digest('hex');

// Internal server-only bridge. Load the immutable grant persisted by trusted
// owner admission, never caller/model fields. No network, send or CRM
// transport here: the existing ledger outbox owns projection.
// Called only by the explicitly enabled server-owned reconciler.
function consumeDraftReceipt(db, taskId, { queueDb } = {}) {
  if (typeof taskId !== 'string' || !/^operator-http-[a-f0-9]{24}-[a-zA-Z0-9_-]{12,100}$/.test(taskId)
      || typeof queueDb !== 'string' || !queueDb) {
    throw new Error('Explicit server draft grant required');
  }
  // Lock order is queue then ledger. Hold the queue writer reservation until
  // the ledger transaction completes, so revocation cannot commit between
  // grant validation and draft persistence. No queue rows are changed here.
  if (!statSync(queueDb).isFile()) throw new Error('Existing queue database required');
  const queue = new DatabaseSync(queueDb);
  let row, grant;
  try {
    queue.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE');
    if (queue.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='operator_draft_grants'").get()) {
      const saved = queue.prepare('SELECT * FROM operator_draft_grants WHERE task_id = ? AND revoked_at IS NULL').get(taskId);
      if (saved) grant = { taskId, prospectId: saved.prospect_id, sourceUrl: saved.source_url, taskDigest: saved.task_digest };
    }
    if (!grant) throw new Error('Explicit server draft grant required');
    row = queue.prepare('SELECT status, source, claim_token, record_json FROM tasks WHERE owner_alias = ? AND id = ?')
      .get('3dvr-managed', taskId);
    const prospect = getProspect(db, grant.prospectId);
    // The ledger validates exact historical replays before checking the
    // current state. Do not reject a valid replay merely because the prospect
    // advanced; a new draft still requires the guarded verified transition.
    if (!prospect || !prospect.source_url || prospect.source_url !== grant.sourceUrl) {
      throw new Error('Verified prospect binding required');
    }
    if (!row || row.status !== 'completed' || row.source !== 'operator-http' || row.claim_token !== null) {
      throw new Error('Completed signed queue receipt required');
    }
    const task = JSON.parse(row.record_json);
    if (task.id !== grant.taskId || task.status !== 'completed' || task.backend !== 'local-plan'
        || task.riskClass !== 'draft' || task.unsafe !== false
        || typeof task.task !== 'string' || taskDigest(task.task) !== grant.taskDigest
        || typeof task.workerDeviceId !== 'string' || !task.workerDeviceId
        || !Number.isFinite(Date.parse(task.startedAt)) || !Number.isFinite(Date.parse(task.updatedAt))
        || Date.parse(task.updatedAt) < Date.parse(task.startedAt)
        || task.resultTruncated || typeof task.resultText !== 'string' || task.resultText.length > 24000) {
      throw new Error('Draft receipt does not match server grant');
    }
    const result = JSON.parse(task.resultText);
    if (result.proposal_only !== true || result.human_review_required !== true || result.executed_actions !== 0
        || typeof result.provider_id !== 'string' || !result.provider_id.startsWith('ollama:')
        || !Array.isArray(result.proposals) || !result.proposals.length
        || !result.proposals.every(p => p?.device_id === 'business-draft' && p.capability === 'business.draft'
          && p.args && typeof p.args === 'object' && !Array.isArray(p.args))) {
      throw new Error('Proposal-only receipt required');
    }
    const key = grant.taskId + ':drafted';
    const payload = { operatorTaskId: task.id, workerDeviceId: task.workerDeviceId,
      proposalOnly: true, humanReviewRequired: true, proposal: result.proposals[0],
      proposals: result.proposals, taskDigest: grant.taskDigest };
    const drafted = transitionProspect(db, { prospectId: prospect.id, toState: 'drafted',
      idempotencyKey: key, payload, expectedFromState: 'verified', expectedSourceUrl: grant.sourceUrl });
    queue.exec('COMMIT');
    return drafted;
  } finally { queue.close(); }
}

module.exports = { consumeDraftReceipt, taskDigest };
