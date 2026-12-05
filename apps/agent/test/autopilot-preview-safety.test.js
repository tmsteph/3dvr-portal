const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const script = path.join(__dirname, '../thomas-agent/node/autopilot.js');

test('legacy autopilot dry-run neither creates nor updates state or calls external probes', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'autopilot-preview-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const stateDir = path.join(tmp, 'state');
  const stateFile = path.join(stateDir, 'autopilot-state.json');
  const guard = path.join(tmp, 'guard.cjs');
  fs.writeFileSync(guard, [
    "const fs = require('node:fs');",
    "const cp = require('node:child_process');",
    "const hit = () => { fs.appendFileSync(process.env.PREVIEW_GUARD_LOG, 'attempt\\n'); throw new Error('external action forbidden in preview'); };",
    "cp.execFile = hit;",
    "globalThis.fetch = hit;",
  ].join('\n'));
  const log = path.join(tmp, 'guard.log');
  const leads = path.join(tmp, 'leads.csv');
  fs.writeFileSync(leads, 'name,link,contact,status,date,variant\nSynthetic,https://example.invalid,,new,,\n');
  const env = {
    PATH: process.env.PATH || '',
    HOME: tmp,
    THREEDVR_AUTOPILOT_STATE_DIR: stateDir,
    THREEDVR_AUTOPILOT_STATE_FILE: stateFile,
    THREEDVR_LEADS_FILE: leads,
    THREEDVR_OUTREACH_LOG_FILE: path.join(tmp, 'outreach.ndjson'),
    THREEDVR_AUTOPILOT_MIN_NEW_LEADS: '5',
    THREEDVR_AUTOPILOT_ENRICH_LIMIT: '10',
    THREEDVR_AUTOPILOT_AUTO_SEND: 'true',
    OPENAI_ADMIN_KEY: 'synthetic-not-a-real-key',
    PREVIEW_GUARD_LOG: log,
  };
  const run = () => spawnSync(process.execPath, ['--require', guard, script, '--dry-run', '--status-probe', 'codex'], { env, encoding: 'utf8', timeout: 10000 });
  const missing = run();
  assert.equal(missing.status, 0, missing.stderr + missing.stdout);
  assert.match(missing.stdout, /dry run: cost probe skipped/);
  assert.equal(fs.existsSync(stateDir), false);
  assert.equal(fs.existsSync(log), false);
  fs.mkdirSync(stateDir);
  const original = JSON.stringify({ version: 1, comboStats: {}, email: { lastHash: '', lastSentAt: '' } });
  fs.writeFileSync(stateFile, original);
  const existing = run();
  assert.equal(existing.status, 0, existing.stderr + existing.stdout);
  assert.equal(fs.readFileSync(stateFile, 'utf8'), original);
  assert.equal(fs.existsSync(log), false);
});
