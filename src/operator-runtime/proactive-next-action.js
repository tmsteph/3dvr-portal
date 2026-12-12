const SAFE_PREPARATIONS = new Set(['draft', 'review', 'verify']);
const APPROVAL_ACTIONS = new Set(['send', 'purchase', 'account_change', 'deploy']);
const PRIORITY = new Map([['urgent', 0], ['high', 1], ['normal', 2], ['low', 3]]);
const WHEN_READY = new Set(['queued', 'ready', 'waiting_human', 'blocked', 'done']);

function reference(value) {
  return typeof value === 'string' && value.trim() === value && value.length > 0;
}

function instant(value) {
  // Require an explicit time zone. Use no ambient clock or local time zone.
  return typeof value === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    ? Date.parse(value) : NaN;
}

function compare(a, b) {
  return a === b ? 0 : a < b ? -1 : 1;
}

function evidenceRefs(item) {
  return Array.isArray(item.evidence)
    ? [...new Set(item.evidence.map(entry => typeof entry === 'string' ? entry : entry?.ref || entry?.url)
      .filter(reference))].sort(compare) : [];
}

function completed(item) {
  return item?.state === 'done'
    && item.metadata?.verificationStatus === 'verified'
    && evidenceRefs(item).length > 0;
}

function grantMatches(grant, item, move, now) {
  return grant?.taskId === item.id && grant.revision === item.updatedAt
    && grant.action === move.action && grant.scopeRef === move.scopeRef
    && instant(grant.expiresAt) > now;
}

function classify(item, move, stateById, grants, now) {
  if (item.state === 'done') return ['blocked', 'Completion has no verified evidence reference.'];
  if (item.state === 'blocked') return ['blocked', 'The workboard records a blocker.'];
  if (item.dependencies?.some(id => !completed(stateById.get(id)))) {
    return ['blocked', 'A dependency has not been verified complete.'];
  }
  if (!reference(move?.scopeRef)) return ['blocked', 'No bounded next step is recorded.'];
  if (!SAFE_PREPARATIONS.has(move.action) && !APPROVAL_ACTIONS.has(move.action)) {
    return ['blocked', 'This action is outside the proposal pilot.'];
  }
  if (!grants.some(grant => grantMatches(grant, item, move, now))) {
    return ['wait_for_approval', 'This exact task revision and action need current approval.'];
  }
  if (APPROVAL_ACTIONS.has(move.action) || item.state === 'waiting_human') {
    return ['wait_for_approval', 'This step still needs a separate human decision outside the pilot.'];
  }
  if (item.risk !== 'low') return ['blocked', 'Only low-risk preparation is supported.'];
  return ['prepare', 'Current authorization covers this reversible preparation.'];
}

/**
 * Read a trusted WorkItem snapshot and propose at most one move. A proposal is
 * never an execution grant. The caller supplies reviewed metadata, scoped
 * grants, and recorded suggestion keys, not raw issue text or tool results.
 */
export function selectProactiveNextAction({
  items = [], grants = [], seen = [], now, quietHours = true,
  urgentOptIn = false, nextCheckIn
} = {}) {
  const nowMs = instant(now);
  const none = reason => ({ outcome: 'no_action', reason, task: null, evidenceRefs: [], notificationEligible: false });
  if (!Number.isFinite(nowMs)) return none('No valid observation time was supplied.');

  const stateById = new Map();
  // Duplicate IDs are ambiguous snapshots, not permission to pick either one.
  for (const item of items) {
    if (reference(item?.id)) stateById.set(item.id, stateById.has(item.id) ? null : item);
  }
  const previous = new Set(seen);
  const candidates = [];
  for (const item of stateById.values()) {
    if (!item || !WHEN_READY.has(item.state) || completed(item)
      || !Number.isFinite(instant(item.updatedAt)) || instant(item.updatedAt) > nowMs) continue;
    const key = JSON.stringify([item.id, item.updatedAt]);
    if (previous.has(key)) continue;
    const move = item.metadata?.nextMove;
    const [outcome, reason] = classify(item, move, stateById, grants, nowMs);
    const deadline = reference(move?.deadlineEvidenceRef) ? instant(move.dueAt) : NaN;
    candidates.push({
      key, outcome, reason, deadline,
      task: { id: item.id, revision: item.updatedAt, ref: reference(item.metadata?.sourceRef) ? item.metadata.sourceRef : item.id },
      move: reference(move?.scopeRef) && reference(move?.action) ? { action: move.action, scopeRef: move.scopeRef } : null,
      evidenceRefs: evidenceRefs(item),
      dueAt: Number.isFinite(deadline) ? move.dueAt : null,
      deadlineEvidenceRef: Number.isFinite(deadline) ? move.deadlineEvidenceRef : null,
      priority: PRIORITY.get(item.priority) ?? PRIORITY.get('normal')
    });
  }

  candidates.sort((a, b) => compare(
    Number.isFinite(a.deadline) ? a.deadline : Infinity,
    Number.isFinite(b.deadline) ? b.deadline : Infinity
  ) || compare(a.priority, b.priority) || compare(a.task.id, b.task.id));
  if (!candidates.length) return none('No new eligible workboard item was found.');

  const { priority: _priority, deadline, ...proposal } = candidates[0];
  const checkIn = instant(nextCheckIn);
  const urgent = urgentOptIn === true && Number.isFinite(deadline)
    && Number.isFinite(checkIn) && checkIn > nowMs && deadline < checkIn;
  return {
    ...proposal,
    // Advisory only; even an eligible notification is never sent here.
    notificationEligible: proposal.outcome === 'wait_for_approval'
      && (urgent || (quietHours === false && (!Number.isFinite(deadline) || deadline >= checkIn)))
  };
}
