#!/usr/bin/env node
// Load-then-null delete of one Gun node (2026-12-11 relay diagnosis,
// fix 2 in ops/gun-writer-audit-2026-12-11.md). Gun only tombstones
// fields the deleting client has loaded, so gun-db's deleteAndVerify
// loads the node in full before nulling it; a bare put(null) from an
// unloaded client deletes nothing — that is how the stuck canary record
// agent-lead-canary-gun-writer-fix-example-com survived 11+ rounds.
//
// Usage:
//   node gun-delete-node.js '<json>'
//   json: {
//     "path": ["3dvr-crm", "<record-id>"],
//     "timeoutMs": 10000,
//     "delayedResultFile": "<path>",   // optional
//     "waitMs": 70000                  // optional, floored at 60000
//   }
//
// With delayedResultFile set, a delayed post-exit absent check is
// scheduled before this process exits; its JSON verdict is appended to
// that file. Only that delayed read proves the tombstone is durable.
// Prints one JSON line (last line of stdout):
//   { "ok": bool, "found": bool, "nulledFields": [...], "verified": bool }
// Exit codes: 0 = deleted (or already absent) and verified absent from a
//             separate process, 4 = delete or verification failed,
//             3 = no peer connection, 2 = bad usage.

const { deleteAndVerify, verifyDelayed } = require('./gun-db');

function fail(code, message) {
  console.error(`gun-delete-node: ${message}`);
  process.exit(code);
}

let config;
try {
  config = JSON.parse(process.argv[2] || '');
} catch {
  fail(2, 'first argument must be a JSON config');
}
if (!config || !Array.isArray(config.path) || config.path.length < 2
  || config.path.some((segment) => typeof segment !== 'string' || !segment)) {
  fail(2, 'config requires a path array of at least two non-empty string segments');
}

(async () => {
  try {
    const result = await deleteAndVerify(config.path, { timeoutMs: config.timeoutMs });
    const out = { ok: true, ...result };
    if (config.delayedResultFile) {
      out.delayed = verifyDelayed([{ path: config.path, absent: true }], {
        waitMs: config.waitMs,
        resultFile: config.delayedResultFile,
      });
    }
    console.log(JSON.stringify(out));
    process.exit(0);
  } catch (error) {
    const message = String((error && error.message) || error);
    console.log(JSON.stringify({ ok: false, error: message }));
    process.exit(/no Gun peer connected/.test(message) ? 3 : 4);
  }
})();
