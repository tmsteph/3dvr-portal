const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('pending startup status remains fail-closed across live and absent sessions', { skip: process.platform !== 'linux' }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-status-'));
  try {
    const bin = path.join(root, 'bin');
    const state = path.join(root, 'state');
    fs.mkdirSync(bin); fs.mkdirSync(state);
    for (const name of ['dirname', 'mkdir', 'cat', 'flock']) {
      const found = spawnSync('/bin/sh', ['-c', 'command -v "$1"', 'sh', name], { encoding: 'utf8' });
      assert.equal(found.status, 0);
      fs.symlinkSync(found.stdout.trim(), path.join(bin, name));
    }
    fs.writeFileSync(path.join(bin, 'tmux'), '#!/bin/bash\n[[ "$1" == has-session ]] || exit 99\n[[ "$FIXTURE_LIVE" == yes ]]\n', { mode: 0o700 });
    const script = path.join(__dirname, '../thomas-agent/scripts/ask-inbox-daemon');
    const marker = path.join(state, 'start.pending');
    const run = (live, action = 'status') => spawnSync('/bin/bash', [script, action], {
      encoding: 'utf8', timeout: 3000,
      env: { HOME: root, PATH: bin, THREEDVR_CONFIG_FILE: path.join(root, 'absent'), THREEDVR_AUTOPILOT_STATE_DIR: state, FIXTURE_LIVE: live }
    });
    assert.equal(run('yes').status, 0);
    assert.equal(run('no').status, 1);
    for (const live of ['yes', 'no']) {
      fs.writeFileSync(marker, 'unresolved fixture\n');
      const r = run(live);
      assert.equal(r.status, 2, r.stdout + r.stderr);
      assert.match(r.stderr, /startup unresolved/);
      assert.equal(fs.readFileSync(marker, 'utf8'), 'unresolved fixture\n');
      fs.unlinkSync(marker);
    }
    fs.symlinkSync(path.join(root, 'missing'), marker);
    assert.equal(run('yes').status, 2);
    assert.match(run('no', 'start').stderr, /startup unresolved/);
    assert.equal(fs.lstatSync(marker).isSymbolicLink(), true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
