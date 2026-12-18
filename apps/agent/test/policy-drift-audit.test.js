const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { audit, blobSha } = require('../thomas-agent/node/policy-drift-audit');

test('policy snapshot detects changed and missing guidance without writing', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'policy-audit-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bytes = Buffer.from('owner stop wins\n');
  const baseline = { 'AGENTS.md': blobSha(bytes) };
  const file = path.join(root, 'AGENTS.md');
  assert.equal(audit(root, baseline).files[0].status, 'missing');
  fs.writeFileSync(file, bytes);
  assert.equal(audit(root, baseline).reviewRequired, false);
  fs.writeFileSync(file, 'changed');
  const report = audit(root, baseline);
  assert.equal(report.reviewRequired, true);
  assert.equal(report.files[0].status, 'changed');
  assert.equal(fs.readFileSync(file, 'utf8'), 'changed');
});
test('hash matches Git blob representation', () => {
  assert.equal(blobSha(Buffer.alloc(0)), 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391');
});
