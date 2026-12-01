const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { getProspect, transitionProspect } = require('./revenue-ledger');

const taskDigest = text => createHash('sha256').update(text).digest('hex');

// Internal server-only bridge. The grant must come from trusted server policy
// at admission, never from a model, HTTP body or returned receipt. No network,
// send or CRM transport here: the existing ledger outbox owns projection.
// No runtime caller is enabled by this module.
function consumeDraftReceipt(db, grant, { queueDb } = {}) {
  if (grant?.capability !== 'revenue.draft' || typeof queueDb !== 'string' || !queueDb
      || typeof grant.prospectId !== 'string' || !grant.prospectId
      || !/^operator-http-[a-f0-9]{24}-[a-zA-Z0-9_-]{12,100}$/.test(grant.taskId || '')
      || !/^[a-f0-9]{64}$/.test(grant.taskDigest || '')) {
    throw new Error('Explicit server draft grant required');
  }
  const prospect = getProspect(db, grant.prospectId);
  if (!prospect || !['verified', 'drafted'].includes(prospect.state)
      || !prospect.source_url || prospect.source_url !== grant.sourceUrl) {
    throw new Error('Verified prospect binding required');
  }
  // Open independently, read-only, fixed owner. A missing DB is an error,
  // not a new queue, and caller-supplied result JSON is never accepted.
  const queue = new DatabaseSync(queueDb, { readOnly: true });
  let row;
  try {
    queue.exec('PRAGMA busy_timeout = 5000');
    row = queue.prepare('SELECT status, source, claim_token, record_json FROM tasks WHERE owner_alias = ? AND id = ?')
      .get('3dvr-managed', grant.taskId);
  } finally { queue.close(); }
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
  const prior = db.prepare('SELECT * FROM revenue_events WHERE idempotency_key = ?').get(key);
  if (prior && (prior.prospect_id !== prospect.id || prior.to_state !== 'drafted'
      || prior.type !== 'state_transition' || prior.payload_json !== JSON.stringify(payload))) {
    throw new Error('Draft receipt binding conflict');
  }
  if (prospect.state !== 'verified' && !prior) throw new Error('Prospect already drafted by another receipt');
  return transitionProspect(db, { prospectId: prospect.id, toState: 'drafted',
    idempotencyKey: key, payload });
}

module.exports = { consumeDraftReceipt, taskDigest };
