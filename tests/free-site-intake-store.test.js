import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFreeSiteIntakeStore, sendFreeSiteIntake } from '../src/outreach/free-site-intake-store.js';
const fixture = t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const store = createFreeSiteIntakeStore(db);
  const input = { clientKey: randomUUID(), name: 'Example', email: 'a+b@example.invalid', offer: 'Synthetic site', owner: 'owner@example.invalid' };
  const accept = async mail => ({ messageId: mail.messageId, accepted: [mail.to], rejected: [] });
  const send = (requestId, sendMail = accept) => sendFreeSiteIntake({ store, requestId, transport: { sendMail }, ownerMail: { subject: 'Owner' }, confirmationMail: { subject: 'Confirmation' } });
  return { db, store, input, send, accept };
};
test('both envelopes reserved atomically with distinct IDs before owner SMTP', async t => {
  const {store,input,send,accept} = fixture(t);
  const {requestId} = store.reserve(input);
  let calls = 0;
  assert.equal((await send(requestId, async mail => {
    if (++calls === 1) {
      assert.equal(store.owners.get(requestId).state, 'sending');
      assert.equal(store.confirmations.get(requestId).state, 'reserved');
      assert.notEqual(store.owners.get(requestId).messageId, store.confirmations.get(requestId).messageId);
    }
    return accept(mail);
  })).outcome, 'accepted');
  assert.equal(calls, 2);
});
test('replay is stable; modified payload is rejected', t => {
  const {store,input} = fixture(t);
  const first = store.reserve(input);
  assert.deepEqual(store.reserve(input), {outcome:'existing', requestId:first.requestId});
  for (const [key,value] of Object.entries({name:'Other',email:'other@example.invalid',offer:'Different',owner:'other@example.invalid'}))
    assert.deepEqual(store.reserve({...input,[key]:value}),{outcome:'conflict'});
});
test('distinct emails do not collide; repeat email keeps opaque lead identity', t => {
  const {store,input} = fixture(t);
  const one = store.confirmations.get(store.reserve(input).requestId);
  const two = store.confirmations.get(store.reserve({...input,clientKey:randomUUID(),email:'a.b@example.invalid'}).requestId);
  const three = store.confirmations.get(store.reserve({...input,clientKey:randomUUID()}).requestId);
  assert.notEqual(one.leadId,two.leadId);
  assert.equal(one.leadId,three.leadId);
  assert.notEqual(one.requestId,three.requestId);
});
test('failed confirmation insert rolls back owner and lead reservations', t => {
  const {db,store,input} = fixture(t);
  db.exec("CREATE TRIGGER reject_confirmation BEFORE INSERT ON free_site_confirmations BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END;");
  assert.throws(()=>store.reserve(input));
  assert.equal(db.prepare('SELECT count(*) AS n FROM free_site_intakes').get().n,0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM free_site_lead_identity').get().n,0);
  db.exec('DROP TRIGGER reject_confirmation');
  assert.equal(store.reserve(input).outcome,'reserved');
});
test('concurrent calls and repeat completed requests never send twice', async t => {
  const {store,input,send,accept} = fixture(t);
  const {requestId} = store.reserve(input);
  const calls=[];
  const transport=async mail=>{calls.push(mail.messageId);await Promise.resolve();return accept(mail);};
  await Promise.all([send(requestId,transport),send(requestId,transport)]);
  assert.equal((await send(requestId,transport)).outcome,'accepted');
  assert.equal(calls.length,2);
  assert.equal(new Set(calls).size,2);
});
test('ambiguous owner send stops confirmation and stays blocked after reopening store', async t => {
  const {db,store,input,send} = fixture(t);
  const {requestId} = store.reserve(input);
  let calls=0;
  assert.equal((await send(requestId,async()=>{calls++;throw Error('synthetic timeout');})).outcome,'owner-pending');
  const reopened=createFreeSiteIntakeStore(db);
  assert.equal(reopened.owners.get(requestId).state,'uncertain');
  assert.equal(reopened.confirmations.get(requestId).state,'reserved');
  assert.equal((await send(requestId,async()=>{calls++;})).outcome,'owner-pending');
  assert.equal(calls,1);
});
test('accepted owner is never repeated after ambiguous confirmation', async t => {
  const {store,input,send,accept} = fixture(t);
  const {requestId} = store.reserve(input);
  let calls=0;
  const transport=async mail=>{if(++calls===2)throw Error('synthetic timeout');return accept(mail);};
  assert.equal((await send(requestId,transport)).outcome,'confirmation-pending');
  assert.equal((await send(requestId,transport)).outcome,'confirmation-pending');
  assert.equal(calls,2);
});
test('interrupted sending owner cannot be automatically reclaimed', async t => {
  const {store,input,send} = fixture(t);
  const {requestId} = store.reserve(input);
  assert.equal(store.owners.begin(requestId),true);
  let calls=0;
  assert.equal((await send(requestId,async()=>{calls++;})).outcome,'owner-pending');
  assert.equal(calls,0);
});

test('disk-backed restart preserves accepted, reserved and interrupted claims', async t => {
  const dir = mkdtempSync(join(tmpdir(), '3dvr-free-site-recovery-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'intake.sqlite');
  const input = {clientKey:randomUUID(),name:'Example',email:'recovery@example.invalid',offer:'Synthetic site',owner:'owner@example.invalid'};
  const other = {...input,clientKey:randomUUID()};
  const third = {...input,clientKey:randomUUID()};
  const calls = [];
  const transport = {sendMail:async mail => {
    calls.push(mail.messageId);
    return {messageId:mail.messageId,accepted:[mail.to],rejected:[]};
  }};
  const send = (store, requestId) => sendFreeSiteIntake({store,requestId,transport,ownerMail:{subject:'Owner'},confirmationMail:{subject:'Confirmation'}});
  let db = new DatabaseSync(path);
  let ids;
  try {
    const store = createFreeSiteIntakeStore(db);
    ids = [input,other,third].map(item=>store.reserve(item).requestId);
    assert.equal((await send(store,ids[0])).outcome,'accepted');
    assert.equal(store.owners.begin(ids[1]),true);
    assert.equal(calls.length,2);
  } finally { db.close(); }
  db = new DatabaseSync(path);
  try {
    const reopened = createFreeSiteIntakeStore(db);
    assert.equal(reopened.replayStatus(input),'accepted');
    assert.equal(reopened.replayStatus(other),'pending');
    assert.equal(reopened.replayStatus(third),'requires-send');
    assert.equal(reopened.reserve(input).requestId,ids[0]);
    assert.equal(reopened.reserve({...input,offer:'Changed'}).outcome,'conflict');
    assert.equal((await send(reopened,ids[0])).outcome,'accepted');
    assert.equal((await send(reopened,ids[1])).outcome,'owner-pending');
    assert.equal(calls.length,2);
    assert.equal((await send(reopened,ids[2])).outcome,'accepted');
    assert.equal(calls.length,4);
    assert.equal(new Set(calls).size,4);
  } finally { db.close(); }
});

test('private startup refuses missing, relative, release-local and non-private paths; preserves reservations across reopen', async t => {
  const { mkdirSync, writeFileSync, chmodSync, symlinkSync, realpathSync } = await import('node:fs');
  const { openPrivateFreeSiteStore } = await import('../src/outreach/free-site-private-store.js');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'free-site-private-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const releaseRoot = join(root, 'release');
  const privateDir = join(root, 'private');
  mkdirSync(releaseRoot, { mode: 0o700 });
  mkdirSync(privateDir, { mode: 0o700 });
  const databasePath = join(privateDir, 'intake.sqlite');
  const open = (path = databasePath) => openPrivateFreeSiteStore({ databasePath: path, releaseRoot });
  assert.throws(() => open('relative.sqlite'));
  assert.throws(() => open());
  const inRelease = join(releaseRoot, 'intake.sqlite');
  writeFileSync(inRelease, '', { mode: 0o600 });
  assert.throws(() => open(inRelease));
  writeFileSync(databasePath, '', { mode: 0o600 });
  chmodSync(databasePath, 0o400);
  assert.throws(() => open());
  chmodSync(databasePath, 0o600);
  chmodSync(privateDir, 0o755);
  assert.throws(() => open());
  chmodSync(privateDir, 0o700);
  const link = join(privateDir, 'link.sqlite');
  symlinkSync(databasePath, link);
  assert.throws(() => open(link));
  const input = { clientKey: randomUUID(), name: 'Example', email: 'synthetic@example.invalid', offer: 'Synthetic site', owner: 'owner@example.invalid' };
  const first = open();
  let requestId;
  try {
    requestId = first.store.reserve(input).requestId;
  } finally {
    first.close();
  }
  const second = open();
  try {
    assert.deepEqual(second.store.reserve(input), { outcome: 'existing', requestId });
  } finally {
    second.close();
  }
});

test('owned service process opens private store, replays accepted intake without SMTP, and fails closed on rejected storage', { timeout: 30000 }, async t => {
  const { spawn } = await import('node:child_process');
  const { once } = await import('node:events');
  const { createServer } = await import('node:net');
  const { mkdirSync, writeFileSync, realpathSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const { setTimeout: delay } = await import('node:timers/promises');
  const { openPrivateFreeSiteStore } = await import('../src/outreach/free-site-private-store.js');
  const repoRoot = resolve(import.meta.dirname, '..');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'free-site-owned-service-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const releaseRoot = join(root, 'releases');
  const activeRoot = join(releaseRoot, 'active');
  const rollbackRoot = join(releaseRoot, 'rollback');
  const privateDir = join(root, 'private');
  mkdirSync(activeRoot, { recursive: true, mode: 0o700 });
  mkdirSync(rollbackRoot, { recursive: true, mode: 0o700 });
  mkdirSync(privateDir, { mode: 0o700 });
  const databasePath = join(privateDir, 'intake.sqlite');
  writeFileSync(databasePath, '', { mode: 0o600 });
  const input = { clientKey: randomUUID(), name: 'Synthetic', email: 'synthetic@example.invalid', offer: 'Synthetic site', owner: 'owner@example.invalid' };
  const initial = openPrivateFreeSiteStore({ databasePath, releaseRoot });
  const ambiguousInput = { ...input, clientKey: randomUUID() };
  const interruptedInput = { ...input, clientKey: randomUUID() };
  let fakeSends = 0;
  try {
    const { requestId } = initial.store.reserve(input);
    const accepted = await sendFreeSiteIntake({
      store: initial.store, requestId,
      transport: { sendMail: async mail => {
        fakeSends++;
        return { messageId: mail.messageId, accepted: [mail.to], rejected: [] };
      }},
      ownerMail: { subject: 'Synthetic owner' },
      confirmationMail: { subject: 'Synthetic confirmation' }
    });
    assert.equal(accepted.outcome, 'accepted');
    assert.equal(fakeSends, 2);
    const ambiguous = initial.store.reserve(ambiguousInput).requestId;
    let attempts = 0;
    const uncertain = await sendFreeSiteIntake({
      store: initial.store, requestId: ambiguous,
      transport: { sendMail: async () => { attempts++; throw Error('synthetic timeout'); } },
      ownerMail: { subject: 'Synthetic owner' }, confirmationMail: { subject: 'Synthetic confirmation' }
    });
    assert.equal(uncertain.outcome, 'owner-pending');
    assert.equal(attempts, 1);
    const interrupted = initial.store.reserve(interruptedInput).requestId;
    assert.equal(initial.store.owners.begin(interrupted), true);
  } finally { initial.close(); }

  async function exercise(path, expectedReady, runChecks, portalRoot = activeRoot, standby = false) {
    const reservation = createServer();
    reservation.listen(0, '127.0.0.1');
    await once(reservation, 'listening');
    const port = reservation.address().port;
    await new Promise((done, reject) => reservation.close(error => error ? reject(error) : done()));
    const origin = 'http://127.0.0.1:' + port;
    // Deliberately do not inherit SMTP passwords, tokens, or production state.
    const child = spawn(process.execPath, ['scripts/self-host-server.mjs'], {
      cwd: repoRoot,
      env: {
        PATH: process.env.PATH || '/usr/bin:/bin',
        HOME: root, TMPDIR: root,
        HOST: '127.0.0.1', PORT: String(port),
        PORTAL_ROOT: portalRoot,
        PORTAL_STANDBY: standby ? 'true' : 'false',
        PORTAL_RATE_LIMIT_DB: ':memory:',
        AUTOMATION_FUNNEL_DB: join(root, 'funnel.sqlite'),
        PORTAL_FREE_SITE_INTAKE_DB: path,
        PORTAL_FREE_SITE_RELEASE_ROOT: releaseRoot,
        GMAIL_USER: input.owner
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const exited = once(child, 'exit');
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    try {
      for (let attempt = 0; attempt < 160 && !output.includes('listening on ' + origin); attempt++) {
        assert.equal(child.exitCode, null, output);
        await delay(50);
      }
      assert.ok(output.includes('listening on ' + origin), output);
      assert.ok(output.includes(JSON.stringify({ event: 'free-site-storage', ready: expectedReady })), output);
      const health = await fetch(origin + '/__3dvr-health', { signal: AbortSignal.timeout(3000) });
      assert.equal(health.status, 200);
      const healthBody = await health.json();
      assert.equal(healthBody.ok, true);
      assert.equal(healthBody.freeSiteStorageReady, expectedReady);
      assert.equal(healthBody.standby, standby);
      assert.ok(!JSON.stringify(healthBody).includes(path), 'health must not reveal the database path');
      async function submit(key, changes = {}, alias = '/api/calendar/reminder-email') {
        return fetch(origin + alias, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
          body: JSON.stringify({ mode: 'free-site-request', name: input.name, email: input.email, offer: input.offer, ...changes }),
          signal: AbortSignal.timeout(3000)
        });
      }
      await runChecks(submit);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      const finished = await Promise.race([exited.then(() => true), delay(2000, false, { ref: false })]);
      if (!finished) { child.kill('SIGKILL'); await exited; }
    }
  }

  await exercise(databasePath, true, async submit => {
    const replay = await submit(input.clientKey);
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).confirmationSent, true);
    assert.equal((await submit(input.clientKey, { offer: 'Changed synthetic description' })).status, 409);
    // A new request cannot send: no SMTP credentials exist in the child.
    assert.equal((await submit(randomUUID())).status, 503);
  });
  // Model a restart under a different release root, using the same candidate
  // code and durable ledger. This is not proof of compatibility with a legacy SHA.
  await exercise(databasePath, true, async submit => {
    const alias = '/api/account-recovery-email';
    const replay = await submit(input.clientKey, {}, alias);
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).confirmationSent, true);
    assert.equal((await submit(input.clientKey, { offer: 'Changed synthetic description' }, alias)).status, 409);
    assert.equal((await submit(randomUUID(), {}, alias)).status, 503);
    for (const key of [ambiguousInput.clientKey, interruptedInput.clientKey]) {
      const pending = await submit(key, {}, alias);
      assert.equal(pending.status, 503);
      assert.equal((await pending.json()).error, 'Request delivery is awaiting verification. Do not submit a new request.');
    }
  }, rollbackRoot);
  await exercise(join(privateDir, 'missing.sqlite'), false, async submit => {
    for (const alias of ['/api/calendar/reminder-email', '/api/account-recovery-email']) {
      const rejected = await submit(input.clientKey, {}, alias);
      assert.equal(rejected.status, 503);
      assert.equal((await rejected.json()).error, 'Free-site intake is temporarily unavailable.');
    }
  }, rollbackRoot);
  // A standby with valid storage must still block both aliases before dispatch.
  await exercise(databasePath, true, async submit => {
    for (const alias of ['/api/calendar/reminder-email', '/api/account-recovery-email']) {
      for (const key of [input.clientKey, randomUUID()]) {
        const rejected = await submit(key, {}, alias);
        assert.equal(rejected.status, 503);
        const body = await rejected.json();
        assert.equal(body.standby, true);
        assert.equal(body.safeMode, true);
      }
    }
  }, rollbackRoot, true);
  const check = openPrivateFreeSiteStore({ databasePath, releaseRoot });
  try {
    assert.equal(check.store.replayStatus(input), 'accepted');
    assert.equal(check.store.replayStatus(ambiguousInput), 'pending');
    assert.equal(check.store.replayStatus(interruptedInput), 'pending');
  } finally { check.close(); }
});

test('private startup refuses unsafe SQLite recovery sidecars before SQLite touches them', async t => {
  const { mkdirSync, writeFileSync, chmodSync, symlinkSync, linkSync, unlinkSync, rmdirSync, lstatSync, readFileSync, realpathSync } = await import('node:fs');
  const { openPrivateFreeSiteStore } = await import('../src/outreach/free-site-private-store.js');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'free-site-sidecar-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const releaseRoot = join(root, 'release');
  const privateDir = join(root, 'private');
  mkdirSync(releaseRoot, { mode: 0o700 });
  mkdirSync(privateDir, { mode: 0o700 });
  const databasePath = join(privateDir, 'intake.sqlite');
  writeFileSync(databasePath, '', { mode: 0o600 });
  const open = () => openPrivateFreeSiteStore({ databasePath, releaseRoot });
  const message = /SQLite recovery files must be private and service-owned/;
  const target = join(privateDir, 'synthetic-target');
  writeFileSync(target, 'synthetic', { mode: 0o600 });
  for (const suffix of ['-journal', '-wal', '-shm']) {
    const path = databasePath + suffix;
    writeFileSync(path, 'synthetic', { mode: 0o600 });
    chmodSync(path, 0o644);
    assert.throws(open, message, suffix + ' permissions');
    assert.equal(lstatSync(path).mode & 0o777, 0o644);
    assert.equal(readFileSync(path, 'utf8'), 'synthetic');
    unlinkSync(path);
    symlinkSync(target, path);
    assert.throws(open, message, suffix + ' symlink');
    assert.ok(lstatSync(path).isSymbolicLink());
    unlinkSync(path);
    symlinkSync(join(privateDir, 'missing'), path);
    assert.throws(open, message, suffix + ' dangling symlink');
    unlinkSync(path);
    linkSync(target, path);
    assert.throws(open, message, suffix + ' hard link');
    assert.equal(lstatSync(path).nlink, 2);
    unlinkSync(path);
    mkdirSync(path, { mode: 0o700 });
    assert.throws(open, message, suffix + ' directory');
    rmdirSync(path);
  }
  assert.equal(readFileSync(target, 'utf8'), 'synthetic');
  const opened = open();
  opened.close();
});

test('private startup accepts genuine private WAL and SHM files and reads existing reservations', async t => {
  const { mkdirSync, writeFileSync, lstatSync, realpathSync } = await import('node:fs');
  const { openPrivateFreeSiteStore } = await import('../src/outreach/free-site-private-store.js');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'free-site-wal-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const releaseRoot = join(root, 'release');
  const privateDir = join(root, 'private');
  mkdirSync(releaseRoot, { mode: 0o700 });
  mkdirSync(privateDir, { mode: 0o700 });
  const databasePath = join(privateDir, 'intake.sqlite');
  writeFileSync(databasePath, '', { mode: 0o600 });
  const db = new DatabaseSync(databasePath);
  try {
    db.exec('PRAGMA journal_mode=WAL');
    const store = createFreeSiteIntakeStore(db);
    const input = { clientKey: randomUUID(), name: 'Synthetic', email: 'synthetic@example.invalid', offer: 'Synthetic', owner: 'owner@example.invalid' };
    const { requestId } = store.reserve(input);
    for (const suffix of ['-wal', '-shm']) {
      const stat = lstatSync(databasePath + suffix);
      assert.ok(stat.isFile());
      assert.equal(stat.mode & 0o777, 0o600);
    }
    const reopened = openPrivateFreeSiteStore({ databasePath, releaseRoot });
    try {
      assert.deepEqual(reopened.store.reserve(input), { outcome: 'existing', requestId });
    } finally { reopened.close(); }
  } finally { db.close(); }
});

test('deploy promotion preserves rendered storage assignments without inheriting unrelated config', async t => {
  const { readFileSync, writeFileSync } = await import('node:fs');
  const { execFileSync } = await import('node:child_process');
  const script = readFileSync(new URL('../scripts/ops/deploy-self-host-portal.sh', import.meta.url), 'utf8');
  const start = script.indexOf('# Candidate and live both load the rendered portal.env.');
  const end = script.indexOf('\nmv "$portal_env.tmp" "$portal_env"', start);
  assert.ok(start >= 0 && end > start, 'promotion fixture must track the actual storage preservation block');
  const block = script.slice(start, end);
  const dir = mkdtempSync(join(tmpdir(), 'free-site-deploy-config-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const previous = join(dir, 'previous env');
  const rendered = join(dir, 'portal env');
  const initial = 'PORT=4320\n';
  const cases = [
    { name: 'quoted paths', had: 'true', before: 'PORTAL_FREE_SITE_INTAKE_DB="/synthetic/a b.sqlite"\nOTHER=ignored\nPORTAL_FREE_SITE_RELEASE_ROOT=/synthetic/releases', expected: 'PORTAL_FREE_SITE_INTAKE_DB="/synthetic/a b.sqlite"\nPORTAL_FREE_SITE_RELEASE_ROOT=/synthetic/releases\n' },
    { name: 'duplicate precedence and explicit empty', had: 'true', before: 'PORTAL_FREE_SITE_INTAKE_DB=/synthetic/old.sqlite\nPORTAL_FREE_SITE_INTAKE_DB=\nPORTAL_FREE_SITE_RELEASE_ROOT=/synthetic/releases\n', expected: 'PORTAL_FREE_SITE_INTAKE_DB=/synthetic/old.sqlite\nPORTAL_FREE_SITE_INTAKE_DB=\nPORTAL_FREE_SITE_RELEASE_ROOT=/synthetic/releases\n' },
    { name: 'unrelated prefix excluded', had: 'true', before: 'PORTAL_FREE_SITE_INTAKE_DB_EXTRA=ignored\n', expected: '' },
    { name: 'first install', had: 'false', before: '', expected: '' }
  ];
  for (const item of cases) {
    rmSync(previous, { force: true });
    if (item.had === 'true') writeFileSync(previous, item.before);
    writeFileSync(rendered + '.tmp', initial);
    execFileSync('/bin/bash', ['--noprofile', '--norc', '-euc', block], {
      env: { PATH: '/usr/bin:/bin', HOME: dir, had_previous_env: item.had, previous_env: previous, portal_env: rendered },
      timeout: 5000
    });
    assert.equal(readFileSync(rendered + '.tmp', 'utf8'), initial + item.expected, item.name);
  }
});

test('deploy rollback restart stays on selected backend even on failure', async () => {
  const { readFileSync } = await import('node:fs');
  const { execFileSync } = await import('node:child_process');
  const script = readFileSync(new URL('../scripts/ops/deploy-self-host-portal.sh', import.meta.url), 'utf8');
  const start = script.indexOf('restart_live_service() {');
  const end = script.indexOf('\nrollback_live() {', start);
  assert.ok(start >= 0 && end > start, 'fixture must use the actual restart function');
  const block = script.slice(start, end);
  const setup = [
    'live_backend="$BACKEND"',
    'calls=""',
    'systemctl() { calls+=s; return "$SYSTEMD_RC"; }',
    'start_with_tmux() { calls+=t; return "$TMUX_RC"; }'
  ].join('\n');
  const invoke = 'if restart_live_service; then rc=0; else rc=$?; fi\nprintf "%s:%s:%s" "$rc" "$live_backend" "$calls"';
  for (const [backend, systemdRc, tmuxRc, expected] of [
    ['systemd', '0', '0', '0:systemd:s'],
    ['systemd', '1', '0', '1:systemd:s'],
    ['systemd', '5', '0', '5:systemd:s'],
    ['tmux', '0', '0', '0:tmux:t'],
    ['tmux', '0', '1', '1:tmux:t'],
    ['', '0', '0', '1::']
  ]) {
    const actual = execFileSync('/bin/bash', ['--noprofile', '--norc', '-euc', [setup, block, invoke].join('\n')], {
      env: { PATH: '/usr/bin:/bin', BACKEND: backend, SYSTEMD_RC: systemdRc, TMUX_RC: tmuxRc }, encoding: 'utf8', timeout: 5000
    });
    assert.equal(actual, expected, backend + ':' + systemdRc + ':' + tmuxRc);
  }
});

test('failed rollback retains recovery environment and reports failure', async t => {
  const { readFileSync, writeFileSync, existsSync, mkdirSync } = await import('node:fs');
  const { spawnSync } = await import('node:child_process');
  const script = readFileSync(new URL('../scripts/ops/deploy-self-host-portal.sh', import.meta.url), 'utf8');
  const start = script.indexOf('rollback_live() {');
  const end = script.indexOf('\ntrap finish_deploy EXIT', start);
  assert.ok(start >= 0 && end > start, 'fixture must use the actual rollback and exit functions');
  const block = script.slice(start, end);
  const root = mkdtempSync(join(tmpdir(), 'free-site-deploy-rollback-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const setup = [
    'previous_release="$ROOT/old-release"',
    'previous_env="$ROOT/previous.env"',
    'portal_env="$ROOT/live.env"',
    'base="$ROOT"',
    'had_previous_env=true',
    'cleanup_candidate() { :; }',
    'atomic_current() { [[ "$OUTCOME" != pointer-fail ]]; }',
    'cp() { [[ "$OUTCOME" != copy-fail ]] && command cp "$@"; }',
    'chmod() { [[ "$OUTCOME" != chmod-fail ]] && command chmod "$@"; }',
    'restart_live_service() { [[ "$OUTCOME" != restart-fail ]]; }'
  ].join('\n');
  const invoke = [
    'promoted=true',
    'validated=false',
    'trap finish_deploy EXIT',
    'exit 4'
  ].join('\n');
  for (const outcome of ['success', 'pointer-fail', 'copy-fail', 'chmod-fail', 'restart-fail']) {
    const dir = join(root, outcome);
    mkdirSync(dir);
    mkdirSync(join(dir, 'old-release'));
    const backup = join(dir, 'previous.env');
    writeFileSync(backup, 'SYNTHETIC=previous\n', { mode: 0o600 });
    writeFileSync(join(dir, 'live.env'), 'SYNTHETIC=candidate\n', { mode: 0o600 });
    const result = spawnSync('/bin/bash', ['--noprofile', '--norc', '-euc', [setup, block, invoke].join('\n')], {
      env: { PATH: '/usr/bin:/bin', ROOT: dir, OUTCOME: outcome },
      encoding: 'utf8', timeout: 5000
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null, outcome);
    const failed = outcome !== 'success';
    assert.equal(result.status, failed ? 7 : 4, outcome + ': ' + result.stderr);
    assert.equal(existsSync(backup), failed, outcome);
    if (failed) {
      assert.match(result.stderr, /retaining recovery environment/);
      assert.equal(readFileSync(backup, 'utf8'), 'SYNTHETIC=previous\n');
    } else {
      assert.equal(readFileSync(join(dir, 'live.env'), 'utf8'), 'SYNTHETIC=previous\n');
    }
  }
});

test('tmux portal startup loads the same private env layer as candidate, and fails closed on source failure', async t => {
  const { readFileSync, writeFileSync, mkdirSync, unlinkSync, chmodSync } = await import('node:fs');
  const { execFileSync, spawnSync } = await import('node:child_process');
  const script = readFileSync(new URL('../scripts/ops/deploy-self-host-portal.sh', import.meta.url), 'utf8');
  const start = script.indexOf('start_with_tmux() {');
  const end = script.indexOf("\nlive_backend=''", start);
  assert.ok(start >= 0 && end > start);
  const block = script.slice(start, end);
  const root = mkdtempSync(join(tmpdir(), 'free-site-tmux-env-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const state = join(root, 'state space');
  const current = join(root, 'release space');
  const bin = join(root, 'bin');
  for (const dir of [state, current, bin]) mkdirSync(dir);
  const common = join(root, 'common env');
  const rendered = join(root, 'portal env');
  const privateEnv = join(root, 'private env');
  const log = join(state, 'server.log');
  const node = join(bin, 'node');
  writeFileSync(node, '#!/bin/bash\nprintf "%s|%s\\n" "$PORTAL_FREE_SITE_INTAKE_DB" "$PORTAL_FREE_SITE_RELEASE_ROOT"\n');
  chmodSync(node, 0o700);
  const mock = [
    'tmux() {',
    '  if [[ $1 == kill-session ]]; then return 1; fi',
    '  [[ $1 == new-session && $2 == -d && $3 == -s && $4 == 3dvr-portal-production && $5 == /bin/bash && $6 == -c ]] || return 99',
    '  shift 4; "$@"',
    '}'
  ].join('\n');
  const env = { PATH: bin + ':/usr/bin:/bin', HOME: root, state, current, common_env: common, portal_env: rendered, portal_secrets_env: privateEnv };
  const args = ['--noprofile', '--norc', '-euc', [block, mock, 'start_with_tmux'].join('\n')];
  const run = () => execFileSync('/bin/bash', args, { env, timeout: 5000 });
  const last = () => readFileSync(log, 'utf8').trimEnd().split('\n').at(-1);
  writeFileSync(common, 'PORTAL_FREE_SITE_INTAKE_DB=/common\nPORTAL_FREE_SITE_RELEASE_ROOT=/common-root\n');
  writeFileSync(rendered, 'PORTAL_FREE_SITE_INTAKE_DB=/rendered\nPORTAL_FREE_SITE_RELEASE_ROOT=/rendered-root\n');
  writeFileSync(privateEnv, 'PORTAL_FREE_SITE_INTAKE_DB="/private path"\n');
  run(); assert.equal(last(), '/private path|/rendered-root');
  writeFileSync(privateEnv, 'PORTAL_FREE_SITE_INTAKE_DB=\n');
  run(); assert.equal(last(), '|/rendered-root');
  unlinkSync(privateEnv);
  run(); assert.equal(last(), '/rendered|/rendered-root');
  unlinkSync(common);
  run(); assert.equal(last(), '/rendered|/rendered-root');
  const before = readFileSync(log, 'utf8');
  unlinkSync(rendered);
  assert.notEqual(spawnSync('/bin/bash', args, { env, timeout: 5000 }).status, 0);
  assert.equal(readFileSync(log, 'utf8'), before);
  writeFileSync(rendered, 'false\n');
  assert.notEqual(spawnSync('/bin/bash', args, { env, timeout: 5000 }).status, 0);
  assert.equal(readFileSync(log, 'utf8'), before);
});

test('candidate promotion requires an exact positive storage startup receipt and rejects failure', async t => {
  const { readFileSync, writeFileSync } = await import('node:fs');
  const { spawnSync } = await import('node:child_process');
  const script = readFileSync(new URL('../scripts/ops/deploy-self-host-portal.sh', import.meta.url), 'utf8');
  const start = script.indexOf('validate_candidate_free_site_storage() {');
  const end = script.indexOf('\nvalidate_workboard() {', start);
  assert.ok(start >= 0 && end > start);
  const call = script.indexOf('if ! validate_candidate_free_site_storage "$candidate_log"; then');
  assert.ok(call > script.indexOf('if ! wait_for_release "$candidate_url"'));
  assert.ok(call < script.indexOf('promoted=true\natomic_current'));
  const root = mkdtempSync(join(tmpdir(), 'free-site-candidate-log-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const log = join(root, 'candidate log');
  const yes = JSON.stringify({ event: 'free-site-storage', ready: true });
  const no = JSON.stringify({ event: 'free-site-storage', ready: false });
  for (const [contents, status] of [
    [null, 1], ['', 1], [no + '\n', 1], [yes + '\n', 0],
    [yes + '\n' + no + '\n', 1], ['prefix ' + yes + '\n', 1]
  ]) {
    rmSync(log, { force: true });
    if (contents !== null) writeFileSync(log, contents);
    const result = spawnSync('/bin/bash', ['--noprofile', '--norc', '-euc',
      script.slice(start, end) + '\nvalidate_candidate_free_site_storage "$LOG"'], {
      env: { PATH: '/usr/bin:/bin', LOG: log }, timeout: 5000
    });
    assert.ifError(result.error);
    assert.equal(result.status, status, String(contents));
  }
});
