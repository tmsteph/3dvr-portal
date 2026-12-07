// Compatibility entry point for the former live Gun canary.
// Never write to the public relay or imply that a local test is hosted E2E.
// The signed dispatch and private-worker tests use synthetic identities and
// temporary SQLite state or injected queues; no managed worker is contacted.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

console.log('ISOLATED ONLY: signed dispatch and private-worker regressions; no hosted execution or CRM acceptance.');
const result = spawnSync(process.execPath, [
  '--test',
  'tests/operator-dispatch.test.js',
  'tests/operator-private-worker.test.js'
], {
  cwd: fileURLToPath(new URL('../', import.meta.url)),
  stdio: 'inherit'
});
if (result.error) {
  console.error('Isolated tests could not start:', result.error.message);
  process.exitCode = 1;
} else {
  process.exitCode = result.status ?? 1;
}
