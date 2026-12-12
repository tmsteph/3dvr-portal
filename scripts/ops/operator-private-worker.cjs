const path = require('node:path');

async function runOnce(queue, config = process.env) {
  const options = { queueStore: 'sqlite', gunSync: false };
  // During a recovery canary, claim only the explicitly pinned health task.
  // A missing/invalid pin or disabled health mode must never drain the backlog.
  const healthOnly = config.THREEDVR_OPERATOR_HEALTH_ONLY === '1';
  const healthId = config.THREEDVR_OPERATOR_HEALTH_TASK_ID || '';
  if (healthOnly && (config.THREEDVR_OPERATOR_HEALTH_ENABLED !== '1'
    || !/^operator-http-health-[0-9a-f]{24}-[a-zA-Z0-9_-]{12,100}$/.test(healthId))) return 0;
  // A recovery canary needs only one indexed SQLite lookup, not a scan and
  // JSON decode of every task on a memory-constrained host.
  const tasks = healthOnly ? [await queue.readTask(healthId, options)].filter(Boolean)
    : await queue.listTasks(options);
  const task = tasks.find(record => {
    if (healthOnly && record.id !== healthId) return false;
    if (!record.id?.startsWith('operator-http-') || record.status !== 'queued' || record.unsafe) return false;
    if (record.id.startsWith('operator-http-health-')) {
      if (config.THREEDVR_OPERATOR_HEALTH_ENABLED !== '1'
        || !/^operator-http-health-[0-9a-f]{24}-[a-zA-Z0-9_-]{12,100}$/.test(record.id)
        || record.queueSource !== 'operator-http' || record.backend !== 'health'
        || record.task !== 'operator-health-v1' || record.tenantAlias !== 'operator-owner'
        || record.approvalStatus !== 'not_required' || record.requiredCapabilities
        || record.maxRuntimeMs !== 1000) return false;
    } else if (record.backend !== 'codex' || record.queueSource !== 'operator-http') return false;
    return queue.canWorkerRunTask(record, options).ok;
  });
  if (!task) return 0;
  // Reuse the existing atomic claim, native executor, and private result storage.
  // Running/uncertain and legacy relay tasks are never replayed by this worker.
  const result = await queue.runQueuedTask(task, options);
  // Selection is not a receipt: a competing worker may win the atomic claim.
  return result?.skipped ? 0 : 1;
}

async function main() {
  if (process.env.THREEDVR_AGENT_QUEUE_STORE !== 'sqlite'
    || process.env.THREEDVR_AGENT_OWNER_ALIAS !== '3dvr-managed') {
    throw new Error('Managed SQLite queue configuration is required.');
  }
  process.env.THREEDVR_AGENT_QUEUE_GUN_SYNC = '0';
  const queue = require(path.join(process.env.THREEDVR_PRIVATE_AGENT_ROOT, 'thomas-agent/node/agent-task-queue.js'));
  for (;;) {
    const count = await runOnce(queue);
    if (count) console.log('Private Operator task attempt finished; verify its terminal receipt in the owner queue.');
    await new Promise(resolve => setTimeout(resolve, 10000));
  }
}

module.exports = { runOnce };
if (require.main === module) main().catch(() => {
  console.error('Private Operator worker stopped; inspect queue configuration and transport.');
  process.exit(1);
});
