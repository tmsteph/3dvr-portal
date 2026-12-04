const path = require('node:path');

// Opt-in, server-owned reconciliation. A completed task is not a draft
// until the existing receipt consumer commits the guarded ledger event.
// A bounded rotating cursor prevents one blocked grant from starving others.
// No projection transport, send, model call or new database is created here.
function createDraftReconciler({ queueDb, ledgerDb, consumeDraftReceipt }) {
  const { DatabaseSync } = require('node:sqlite');
  const { realpathSync, statSync } = require('node:fs');
  if (!queueDb || !ledgerDb || !path.isAbsolute(queueDb) || !path.isAbsolute(ledgerDb)
      || !statSync(queueDb).isFile() || !statSync(ledgerDb).isFile()
      || realpathSync(queueDb) === realpathSync(ledgerDb)) {
    throw new Error('Explicit distinct existing queue and ledger files required.');
  }
  let cursor = '';
  // Bounded process-local memo of already validated receipts. The ledger
  // remains authoritative: a missing/replaced event forces full revalidation.
  const settled = new Map();
  return function reconcileDrafts() {
    const queue = new DatabaseSync(queueDb, { readOnly: true });
    let rows;
    try {
      queue.exec('PRAGMA busy_timeout = 5000');
      if (!queue.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='operator_draft_grants'").get()) {
        return { attempted: 0, drafted: 0, replayed: 0, failed: 0 };
      }
      rows = queue.prepare(`
        SELECT g.task_id FROM operator_draft_grants g JOIN tasks t
          ON t.id = g.task_id AND t.owner_alias = '3dvr-managed'
        WHERE g.revoked_at IS NULL AND t.source = 'operator-http'
          AND t.status = 'completed' AND t.claim_token IS NULL AND g.task_id > ?
        ORDER BY g.task_id LIMIT 3
      `).all(cursor);
    } finally { queue.close(); }
    const summary = { attempted: rows.length, drafted: 0, replayed: 0, failed: 0 };
    if (!rows.length) { cursor = ''; return summary; }
    // Reopen existing files only; refuse replacement/missing paths rather
    // than silently creating a new ledger. Receipt consumer rechecks grants.
    if (!statSync(ledgerDb).isFile()) throw new Error('Existing ledger required.');
    const ledger = new DatabaseSync(ledgerDb);
    try {
      ledger.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON');
      for (const row of rows) {
        try {
          const cachedEvent = settled.get(row.task_id);
          const persisted = cachedEvent && ledger.prepare(
            'SELECT id FROM revenue_events WHERE idempotency_key = ? AND id = ?'
          ).get(row.task_id + ':drafted', cachedEvent);
          if (persisted) {
            // A previously validated durable event is not new work. Avoid
            // reserving the queue writer lock on every idle worker tick.
            summary.replayed++;
          } else {
            settled.delete(row.task_id);
            const receipt = consumeDraftReceipt(ledger, row.task_id, { queueDb });
            summary[receipt.replayed ? 'replayed' : 'drafted']++;
            if (receipt.event?.id) {
              settled.set(row.task_id, receipt.event.id);
              if (settled.size > 256) settled.delete(settled.keys().next().value);
            }
          }
        } catch {
          // Leave the grant eligible for another pass; never report a
          // failed handoff as drafted and never replay inference.
          summary.failed++;
        }
        cursor = row.task_id;
      }
      if (rows.length < 3) cursor = '';
      return summary;
    } finally { ledger.close(); }
  };
}

async function runOnce(queue, { reconcileDrafts } = {}) {
  const options = { queueStore: 'sqlite', gunSync: false };
  const tasks = await queue.listTasks(options);
  const now = Date.now();
  const task = tasks.find(record => record.id?.startsWith('operator-http-')
    && (record.status === 'queued' || (record.status === 'running'
      && record.backend === 'local-plan' && record.queueSource === 'operator-http'
      && record.riskClass === 'draft' && Number.isFinite(record.claimExpiresAt)
      && record.claimExpiresAt <= now))
    && (record.backend === 'codex' || (record.backend === 'local-plan'
      && process.env.THREEDVR_OPERATOR_LOCAL_PLAN_ENABLED === '1'
      && process.env.OPERATOR_MODEL_LOCAL_ONLY === '1'))
    && !record.unsafe
    && queue.canWorkerRunTask(record, options).ok);
  if (!task) {
    if (reconcileDrafts) reconcileDrafts();
    return 0;
  }
  // Reuse the existing atomic claim, native executor, and private result storage.
  // Only expired, server-originated proposal-only local plans may be reclaimed.
  // Running/uncertain Codex and legacy relay tasks are never replayed.
  const result = await queue.runQueuedTask(task, options);
  if (reconcileDrafts) reconcileDrafts();
  // Listing is not a claim. A competing worker may have acquired the task
  // after our snapshot; skipped work is not proof of local execution.
  return result?.skipped ? 0 : 1;
}

async function main() {
  if (process.env.THREEDVR_AGENT_QUEUE_STORE !== 'sqlite'
    || process.env.THREEDVR_AGENT_OWNER_ALIAS !== '3dvr-managed') {
    throw new Error('Managed SQLite queue configuration is required.');
  }
  process.env.THREEDVR_AGENT_QUEUE_GUN_SYNC = '0';
  const queue = require(path.join(process.env.THREEDVR_PRIVATE_AGENT_ROOT, 'thomas-agent/node/agent-task-queue.js'));
  let reconcileDrafts;
  if (process.env.THREEDVR_OPERATOR_DRAFT_HANDOFF_ENABLED === '1') {
    const { consumeDraftReceipt } = require(path.join(process.env.THREEDVR_PRIVATE_AGENT_ROOT,
      'thomas-agent/node/operator-revenue-draft.js'));
    const reconcile = createDraftReconciler({
      queueDb: process.env.THREEDVR_AGENT_QUEUE_DB,
      ledgerDb: process.env.THREEDVR_REVENUE_LEDGER_FILE,
      consumeDraftReceipt,
    });
    reconcileDrafts = () => {
      try {
        const summary = reconcile();
        if (summary.drafted || summary.failed) console.log('Private Operator draft reconciliation:', JSON.stringify(summary));
      } catch {
        console.error('Private Operator draft reconciliation blocked; will retry.');
      }
    };
  }
  for (;;) {
    const count = await runOnce(queue, { reconcileDrafts });
    if (count) console.log('Private Operator task processed; result saved in the owner queue.');
    await new Promise(resolve => setTimeout(resolve, 10000));
  }
}

module.exports = { runOnce, createDraftReconciler };
if (require.main === module) main().catch(() => {
  console.error('Private Operator worker stopped; inspect queue configuration and transport.');
  process.exit(1);
});
