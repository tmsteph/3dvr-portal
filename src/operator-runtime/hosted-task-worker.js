import { executeRepoStatus } from './hosted-task-executor.js';
import { parseProspectCandidate } from './hosted-task-admission.js';
import { createRevenueLeadWorkItem } from './revenue-workflow.js';

// No model, network, CRM write, or send. A submitted source is not verified evidence.
function reviewProspect(task) {
  const candidate = parseProspectCandidate(task.prospect);
  if (!candidate || task.status !== 'running') throw new Error('invalid_prospect');
  const workItem = createRevenueLeadWorkItem({
    id: task.id, leadName: candidate.name, stage: 'research', relationship: 'unknown',
    state: 'ready', metadata: { candidateSource: candidate.source, claimedNeed: candidate.need,
      sourceVerified: false }
  });
  return JSON.stringify({ kind: 'prospect-review', workItem, qualified: false, sent: false,
    approvalRequired: true, draft: 'Could we start by confirming the workflow, expected outcome, budget and decision-maker before quoting a small discovery milestone?',
    nextAction: 'Verify the original public listing, buyer identity, budget, fit and permitted contact route before requesting approval.' });
}

// Single bounded worker iteration. This is intentionally not an HTTP endpoint:
// authentication, quota accounting, and worker isolation must be wired first.
export async function runHostedTaskOnce(store, id, options = {}) {
  const task = await store.claim(id, options.leaseMs || 60_000);
  if (!task) return { claimed: false };
  const controller = new AbortController();
  const deadline = Date.parse(task.leaseUntil);
  // A lease can expire without recovery changing its status or token.
  if (!Number.isFinite(deadline) || deadline <= Date.now()) {
    return { claimed: true, completed: false, taskId: id, error: 'task_execution_failed' };
  }
  const deadlineTimer = setTimeout(() => controller.abort(), Math.max(0, deadline - Date.now()));
  let checking = false;
  const timer = setInterval(async () => {
    if (checking) return;
    checking = true;
    try {
      const current = await store.get(task.tenantId, id);
      if (!current || current.status !== 'running' || current.leaseToken !== task.leaseToken || !(Date.parse(current.leaseUntil) > Date.now())) {
        controller.abort();
      }
    } catch {
      controller.abort();
    } finally {
      checking = false;
    }
  }, 100);
  try {
    const signal = options.signal
      ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
    signal.throwIfAborted();
    if (Date.now() >= deadline) throw new Error('lease_expired');
    const result = task.kind === 'prospect-review'
      ? (options.allowProspectReview === true ? reviewProspect(task) : (() => { throw new Error('unsupported_task'); })())
      : await executeRepoStatus(task, { ...options, signal });
    // Even a transport that ignores abort must not publish a revoked result.
    signal.throwIfAborted();
    if (Date.now() >= deadline) throw new Error('lease_expired');
    const saved = await store.complete(id, result, task.leaseToken);
    return { claimed: true, completed: saved, taskId: id };
  } catch (error) {
    // Leave the lease for controlled retry/recovery; never expose upstream details.
    return { claimed: true, completed: false, taskId: id, error: 'task_execution_failed' };
  } finally {
    clearInterval(timer);
    clearTimeout(deadlineTimer);
  }
}
