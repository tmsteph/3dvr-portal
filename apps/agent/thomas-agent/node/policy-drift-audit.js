// Read-only policy change detector. A match is not proof of runtime enforcement.
const { readFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');

const BASELINE = Object.freeze({
  "AGENTS.md": "6698913453b6b126833eb1161336cb0641a95300",
  "apps/agent/AGENTS.md": "846238abc62c36a64225fdce511f68776120f718"
});
function blobSha(bytes) {
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}
function audit(root, baseline = BASELINE) {
  const files = Object.entries(baseline).map(([file, expected]) => {
    try {
      const actual = blobSha(readFileSync(path.join(root, file)));
      return { file, expected, actual, status: actual === expected ? 'unchanged' : 'changed' };
    } catch (error) {
      return { file, expected, status: error.code === 'ENOENT' ? 'missing' : 'unreadable' };
    }
  });
  return { reviewRequired: files.some(file => file.status !== 'unchanged'), files };
}
if (require.main === module) {
  const root = path.resolve(__dirname, '../../../..');
  const report = audit(root);
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.reviewRequired ? 1 : 0;
}
module.exports = { audit, blobSha };
