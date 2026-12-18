const REPO = /^[a-zA-Z0-9_.-]{1,100}\/[a-zA-Z0-9_.-]{1,100}$/;
const KEY = /^[a-zA-Z0-9_-]{8,128}$/;
const MAX_ACTIVE = 2;

// A signed string binds the exact candidate snapshot without object-comparison ambiguity.
export function parseProspectCandidate(value) {
  if (typeof value !== 'string' || value.length > 1200) return null;
  let data;
  try { data = JSON.parse(value); } catch { return null; }
  if (!data || Array.isArray(data) || typeof data !== 'object' ||
      Object.keys(data).sort().join(',') !== 'name,need,source') return null;
  const bounded = (v, max) => typeof v === 'string' && v.trim().length > 0 &&
    v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);
  if (!bounded(data.name, 100) || !bounded(data.need, 250) || !bounded(data.source, 300)) return null;
  try {
    const url = new URL(data.source);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
  } catch { return null; }
  return { name: data.name.trim(), need: data.need.trim(), source: data.source.trim() };
}

export function admitHostedTask({ tenantId, request, existing = [], limits = {} }) {
  if (typeof tenantId !== 'string' || !/^[a-zA-Z0-9:._-]{1,256}$/.test(tenantId)) {
    return { ok: false, reason: 'unauthenticated' };
  }
  const repoStatus = request?.kind === 'repo-status' && typeof request.repository === 'string' &&
    REPO.test(request.repository) && !request.repository.includes('..');
  const prospectReview = request?.kind === 'prospect-review' && limits.allowProspectReview === true &&
    parseProspectCandidate(request.prospect) && request.repository === undefined;
  if ((!repoStatus && !prospectReview) || !KEY.test(request?.idempotencyKey || '')) {
    return { ok: false, reason: 'invalid_request' };
  }
  const owned = existing.filter(item => item.tenantId === tenantId);
  const prior = owned.find(item => item.idempotencyKey === request.idempotencyKey);
  if (prior) {
    if (prior.kind !== request.kind || prior.repository !== request.repository || (prospectReview && prior.prospect !== request.prospect)) {
      return { ok: false, reason: 'idempotency_conflict' };
    }
    return { ok: true, duplicate: true, task: prior };
  }
  const active = owned.filter(item => ['queued', 'running', 'waiting_approval'].includes(item.status)).length;
  const cap = Number.isSafeInteger(limits.maxActive) && limits.maxActive >= 0
    ? Math.min(limits.maxActive, MAX_ACTIVE) : MAX_ACTIVE;
  if (active >= cap) return { ok: false, reason: 'concurrency_limit' };
  // Missing, malformed, and exhausted budgets must not authorize new work.
  if (!Number.isSafeInteger(limits.remainingCents) || limits.remainingCents <= 0) {
    return { ok: false, reason: 'budget_exhausted' };
  }
  return { ok: true, duplicate: false, task: {
    tenantId, kind: request.kind, ...(prospectReview ? { prospect: request.prospect } : { repository: request.repository }),
    idempotencyKey: request.idempotencyKey, status: 'queued'
  } };
}

export function taskVisibleToTenant(task, tenantId) {
  return Boolean(task && typeof tenantId === 'string' && tenantId.length > 0 &&
    task.tenantId === tenantId);
}
