#!/usr/bin/env node
// Standing Gun relay durability canary (2026-12-11 relay diagnosis,
// fix 1 in ops/gun-writer-audit-2026-12-11.md). The OVH relay
// intermittently never merges a client-put node, silently, and a
// write-time read-back cannot detect it: while the writer is connected,
// mesh GET fan-out can serve the read from the writer's own graph. This
// canary measures the drop rate without touching the relay.
//
// One cycle (every phase a separate process; the driver itself never
// opens a Gun client, so it cannot mask a result):
//   1. WRITE  a child writes one canary record `diag-canary-<UTC stamp>`
//      under the CRM root through the standard gun-db route (peer gate
//      + write-time cross-process verification) and EXITS.
//   2. WAIT   >=60s (default 70s; GUN_CANARY_WAIT_MS, floored at 60s).
//   3. READ   a fresh gun-verify-read.js process reads the record back.
//      Only this delayed post-exit read counts: landed vs dropped.
//   4. DELETE a gun-delete-node.js child removes the canary with the
//      load-then-null procedure and EXITS.
//   5. WAIT   >=60s again, then a fresh verifier confirms the tombstone
//      with an absent check (deleteDurable).
//
// Prints exactly one JSON verdict line on stdout:
//   { ok, canary, token, writeVerified, delayedRead: "landed"|"dropped",
//     deleteVerified, deleteDurable, waitMs, startedAt, finishedAt }
// Exit 0 only when the write landed durably AND the delete is durable;
// exit 5 when the cycle completed but durability failed; exit 4 when a
// phase errored before a verdict could be formed.

const { execFile } = require('child_process');
const path = require('path');

const WAIT_MS = Math.max(60000, Number(process.env.GUN_CANARY_WAIT_MS) || 70000);
const CRM_ROOT = process.env.THREEDVR_GUN_CANARY_ROOT || '3dvr-crm';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function runChild(args, timeoutMs) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      args,
      { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout) => {
        const line = String(stdout || '').trim().split('\n').filter(Boolean).pop();
        let parsed = null;
        try { parsed = line ? JSON.parse(line) : null; } catch { parsed = null; }
        resolve({ code: error ? (error.code ?? 4) : 0, parsed, raw: line || '' });
      }
    );
  });
}

function stamp(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

async function writePhase(name, token, startedAt) {
  const db = require('./gun-db');
  const payload = {
    id: name,
    recordType: 'diag-canary',
    name: `Gun relay diag canary ${name}`,
    status: 'Diag Canary',
    canaryToken: token,
    source: 'gun-relay-canary',
    createdAt: startedAt,
    updatedAt: startedAt,
  };
  const check = { path: [CRM_ROOT, name], field: 'canaryToken', equals: token };
  await db.putAndVerify(db.gun.get(CRM_ROOT).get(name), payload, check);
  console.log(JSON.stringify({ ok: true, canary: name }));
  process.exit(0);
}

async function main() {
  if (process.argv[2] === '--write') {
    let job;
    try {
      job = JSON.parse(process.argv[3] || '');
    } catch {
      console.error('gun-relay-canary: --write requires a JSON job argument');
      process.exit(2);
    }
    try {
      await writePhase(job.name, job.token, job.startedAt);
    } catch (error) {
      console.log(JSON.stringify({ ok: false, error: String((error && error.message) || error) }));
      process.exit(4);
    }
    return;
  }

  const startedAt = new Date().toISOString();
  const name = `diag-canary-${stamp(new Date())}`;
  const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const verdict = {
    ok: false,
    canary: name,
    token,
    writeVerified: false,
    delayedRead: 'dropped',
    deleteVerified: false,
    deleteDurable: false,
    waitMs: WAIT_MS,
    startedAt,
    finishedAt: null,
  };

  const write = await runChild(
    [__filename, '--write', JSON.stringify({ name, token, startedAt })],
    90000
  );
  if (!write.parsed || !write.parsed.ok) {
    verdict.error = `write phase failed: ${write.raw || `exit ${write.code}`}`;
    verdict.finishedAt = new Date().toISOString();
    console.log(JSON.stringify(verdict));
    process.exit(4);
  }
  verdict.writeVerified = true;

  await sleep(WAIT_MS);
  const read = await runChild(
    [path.join(__dirname, 'gun-verify-read.js'), JSON.stringify({
      relay: process.env.THREEDVR_GUN_RELAY || 'wss://portal.3dvr.tech/gun-relay',
      timeoutMs: 15000,
      checks: [{ path: [CRM_ROOT, name], field: 'canaryToken', equals: token }],
    })],
    60000
  );
  verdict.delayedRead = read.parsed && read.parsed.ok ? 'landed' : 'dropped';

  const del = await runChild(
    [path.join(__dirname, 'gun-delete-node.js'), JSON.stringify({ path: [CRM_ROOT, name] })],
    90000
  );
  verdict.deleteVerified = Boolean(del.parsed && del.parsed.ok);

  await sleep(WAIT_MS);
  const readAbsent = await runChild(
    [path.join(__dirname, 'gun-verify-read.js'), JSON.stringify({
      relay: process.env.THREEDVR_GUN_RELAY || 'wss://portal.3dvr.tech/gun-relay',
      timeoutMs: 15000,
      checks: [{ path: [CRM_ROOT, name], absent: true }],
    })],
    60000
  );
  verdict.deleteDurable = Boolean(readAbsent.parsed && readAbsent.parsed.ok);

  verdict.ok = verdict.delayedRead === 'landed' && verdict.deleteDurable;
  verdict.finishedAt = new Date().toISOString();
  console.log(JSON.stringify(verdict));
  process.exit(verdict.ok ? 0 : 5);
}

main().catch((error) => {
  console.log(JSON.stringify({ ok: false, error: String((error && error.message) || error) }));
  process.exit(4);
});
