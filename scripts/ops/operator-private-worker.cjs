const path = require('node:path');

async function runOnce(queue) {
  const options = { queueStore: 'sqlite', gunSync: false };
  // Avoid loading terminal receipts and running tasks on every idle poll.
  const tasks = await queue.listTasks({ ...options, queuedOnly: true });
  // The store lists newest updates first. Select the oldest eligible enqueue
  // so a steady stream of new requests cannot starve existing signed work.
  let task;
  let oldest = Infinity;
  for (const record of tasks) {
    if (!record.id?.startsWith('operator-http-') || record.status !== 'queued'
      || record.backend !== 'codex' || record.unsafe
      || !queue.canWorkerRunTask(record, options).ok) continue;
    const timestamp = Date.parse(record.createdAt || record.updatedAt || '');
    const queuedAt = Number.isFinite(timestamp) ? timestamp : Infinity;
    if (!task || queuedAt < oldest) {
      task = record;
      oldest = queuedAt;
    }
  }
  if (!task) return 0;
  // Reuse the existing atomic claim, native executor, and private result storage.
  // Running/uncertain and legacy relay tasks are never replayed by this worker.
  const result = await queue.runQueuedTask(task, options);
  // A lost claim or policy change returns a skipped result without a terminal
  // write. Do not count it as execution; terminal skipped results are also
  // conservatively omitted from this diagnostic count.
  return result?.skipped !== true && typeof result?.ok === 'boolean' ? 1 : 0;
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
    if (count) console.log('Private Operator execution returned; check signed task status for its terminal receipt.');
    await new Promise(resolve => setTimeout(resolve, 10000));
  }
}

module.exports = { runOnce };
if (require.main === module) main().catch(() => {
  console.error('Private Operator worker stopped; inspect queue configuration and transport.');
  process.exit(1);
});
